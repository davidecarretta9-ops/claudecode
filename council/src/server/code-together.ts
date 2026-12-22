import { AGENT_NAME, applyCodeEvent, clip, soloConfig, type CodeConfig, type CodeEvent, type CodeItem, type CodeStep, type CodeTask } from '@/lib/code';
import { otherProvider } from '@/lib/catalog';
import { parseVerdict } from '@/lib/turn';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, AgentCall } from './code-agents';
import * as prompts from './code-prompts';
import { CouncilError, NEEDS_USER, toAppError } from './errors';

/** Dopo il secondo controllo chi scrive corregge ancora, poi ci si ferma: costi e tempi restano prevedibili. */
export const MAX_REVIEWS = 2;

interface Deps {
  config: CodeConfig;
  prompt: string;
  signal: AbortSignal;
  /** Avvia l'agente giusto, con la sua chiave e la sua memoria. */
  run: (provider: Provider, call: Omit<AgentCall, 'apiKey' | 'memory' | 'remember'>) => ReturnType<Agent>;
  emit: AgentCall['emit'];
  ask: AgentCall['ask'];
  /** Le modifiche presenti nella cartella secondo Git, oppure null se non lo usa. */
  changes: () => Promise<string | null>;
}

interface Outcome {
  text: string;
  items: CodeItem[];
  /** Solo per i controlli. */
  agrees?: boolean;
}

/**
 * Claude Agent e Codex insieme.
 *
 *   1. entrambi studiano la richiesta e preparano un piano, in parallelo e senza modificare nulla
 *   2. uno realizza, tenendo conto dei due piani
 *   3. l'altro controlla e, se serve, il primo corregge
 *
 * Scrive sempre e solo uno: due agenti che modificano gli stessi file si sovrascriverebbero.
 */
export async function workTogether({ config, prompt, signal, run, emit, ask, changes }: Deps): Promise<void> {
  const writer = config.provider;
  const partner = otherProvider(writer);
  const readOnly = config.access === 'read';
  const inner = new AbortController();
  const linked = AbortSignal.any([signal, inner.signal]);
  const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let cost = 0;
  let counter = 0;
  let lastError: AppError | undefined;

  /** Un intervento. Restituisce null se l'agente non ce l'ha fatta ma si può proseguire. */
  async function act(
    kind: CodeStep['kind'],
    provider: Provider,
    instruction: string,
    { tolerant = false } = {},
  ): Promise<Outcome | null> {
    const id = `p${++counter}`;
    const solo = soloConfig(config, provider);
    const step: CodeStep = { id, kind, provider, model: solo.model, effort: solo.effort, status: 'running', startedAt: Date.now() };
    const finish = (patch: Partial<CodeStep>) => emit({ type: 'step', step: { ...step, ...patch, ms: Date.now() - step.startedAt } });
    emit({ type: 'step', step });

    // Copia locale dell'intervento: serve a sapere cosa ha scritto e quali file ha toccato.
    let local: Pick<CodeTask, 'items'> = { items: [] };
    const relay = (ev: CodeEvent) => {
      local = applyCodeEvent(local as CodeTask, ev);
      emit(ev as Parameters<typeof emit>[0]);
    };
    try {
      linked.throwIfAborted();
      await run(provider, {
        config: { ...solo, access: kind === 'work' || kind === 'fix' ? config.access : 'read' },
        prompt: instruction,
        stage: kind,
        signal: linked,
        ask,
        emit: (ev) => {
          if (linked.aborted) return;
          // Gli agenti ricominciano a numerare i passaggi a ogni intervento.
          if (ev.type === 'item') relay({ type: 'item', item: { ...ev.item, id: `${id}/${ev.item.id}`, step: id } });
          else if (ev.type === 'delta') relay({ ...ev, id: `${id}/${ev.id}` });
          else if (ev.type === 'usage') {
            for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += ev.usage[k];
            cost += ev.cost;
            emit({ type: 'usage', usage: { ...usage }, cost });
          } else emit(ev);
        },
      });
      linked.throwIfAborted();
      const last = local.items.findLast((i) => i.kind === 'text' && i.text.trim());
      let text = last && 'text' in last ? last.text : '';
      if (!text) throw new CouncilError({ code: 'internal', provider, message: `${AGENT_NAME[provider]} ha finito senza scrivere nulla.` });
      let agrees: boolean | undefined;
      if (kind === 'review') {
        ({ text, agrees } = parseVerdict(text));
        emit({ type: 'item', item: { ...last!, status: 'done', text: text || 'Va bene così.' } as CodeItem });
      }
      finish({ status: 'done', agrees });
      return { text, items: local.items, agrees };
    } catch (e) {
      const error: AppError = linked.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
      finish({ status: 'error' });
      lastError = error;
      if (error.code === 'stopped' || (NEEDS_USER.has(error.code) && !tolerant)) throw new CouncilError(error);
      return null;
    }
  }

  /** Se un problema ferma uno dei due, si ferma anche l'altro e si aspetta che abbia finito. */
  async function bothPlans() {
    let first: unknown;
    const stop = (e: unknown) => {
      first ??= e;
      inner.abort();
      throw e;
    };
    const results = await Promise.allSettled([
      act('plan', writer, prompts.plan(prompt, partner)).catch(stop),
      act('plan', partner, prompts.plan(prompt, writer)).catch(stop),
    ]);
    if (first) throw first;
    return results.map((r) => (r.status === 'fulfilled' ? r.value : null));
  }

  const [own, others] = await bothPlans();
  if (!own && !others) throw new CouncilError(lastError!);
  if (!own || !others) {
    emit({ type: 'notice', text: `${lastError!.message} Manca il piano di ${AGENT_NAME[own ? partner : writer]}.` });
  }

  if (readOnly) {
    if (!(await act('answer', writer, prompts.answer(prompt, others?.text, partner)))) throw new CouncilError(lastError!);
    return;
  }

  const before = await changes();
  const done = await act('work', writer, prompts.work(prompt, others?.text, partner));
  if (!done) throw new CouncilError(lastError!);

  const items = [...done.items];
  let summary = done.text;
  for (let n = 1; n <= MAX_REVIEWS; n++) {
    const now = await changes();
    const edited = items.some((i) => i.kind === 'edit' && i.status === 'done');
    // Senza Git non si può sapere se un comando ha cambiato dei file: nel dubbio si controlla.
    const touched = edited || now !== before || (now === null && items.some((i) => i.kind === 'command'));
    if (!touched) return; // era una domanda: non c'è nulla da controllare

    const review = await act(
      'review',
      partner,
      prompts.review(prompt, writer, { summary, changes: describe(items, now, !!before), again: n > 1, last: n === MAX_REVIEWS }),
      { tolerant: true },
    );
    if (!review) {
      emit({ type: 'notice', text: `${lastError!.message} Il lavoro è fatto, ma ${AGENT_NAME[partner]} non l’ha controllato${n > 1 ? ' dopo le correzioni' : ''}.` });
      return;
    }
    if (review.agrees) return;

    const fixed = await act('fix', writer, prompts.fix(review.text, partner), { tolerant: true });
    if (!fixed) {
      emit({ type: 'notice', text: `${lastError!.message} Restano i problemi indicati nel controllo di ${AGENT_NAME[partner]}.` });
      return;
    }
    items.push(...fixed.items);
    summary = fixed.text;
  }
  emit({
    type: 'notice',
    text: `Dopo ${MAX_REVIEWS} controlli c’erano ancora osservazioni. ${AGENT_NAME[writer]} le ha esaminate, ma senza un altro controllo: dai un’occhiata alle modifiche.`,
  });
}

/** Cosa è cambiato, per chi controlla: con Git le righe esatte, altrimenti ciò che si sa dei file toccati. */
function describe(items: CodeItem[], git: string | null, dirty: boolean): string {
  const files = items.flatMap((i) => (i.kind === 'edit' && i.status === 'done' ? i.files : []));
  const names = [...new Set(files.map((f) => f.path))];
  const list = names.length ? `File modificati: ${names.join(', ')}` : 'File modificati: non indicati.';
  if (git) {
    const note = dirty ? '\nQui sotto ci sono anche modifiche che esistevano già prima di questo lavoro.' : '';
    return `${list}${note}\n\n${clip(git, 60_000)}`;
  }
  const diffs = files.filter((f) => f.diff).map((f) => `${f.path}\n${f.diff}`);
  return `${list}${diffs.length ? `\n\n${clip(diffs.join('\n\n'), 60_000)}` : ''}`;
}
