import { AGENT_NAME, applyCodeEvent, clip, soloConfig, type CodeConfig, type CodeEvent, type CodeItem, type CodeStep, type CodeTask } from '@/lib/code';
import { otherProvider } from '@/lib/catalog';
import { covers, filesOf, isShared, parseSplit, partsOf, turnOrder, withoutSplit, type Split } from '@/lib/split';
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
  /** Solo per 'agree' e 'review'. */
  agrees?: boolean;
  /** Solo per 'split', se si è capita. */
  split?: Split;
}

/**
 * Claude Agent e Codex insieme.
 *
 *   1. entrambi studiano la richiesta e preparano un piano, in parallelo e senza modificare nulla
 *   2. chi coordina propone un piano comune e divide il lavoro; l'altro approva o chiede modifiche
 *   3. ognuno fa la sua parte, nello stesso momento se i file sono diversi, altrimenti a turno
 *   4. chi coordina unisce le parti e prova l'insieme
 *   5. l'altro controlla e, se serve, il primo corregge
 *
 * Se il lavoro è piccolo o non si può dividere, lo realizza uno solo e l'altro controlla.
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

  const WRITES = new Set<CodeStep['kind']>(['work', 'join', 'fix']);

  /** Un intervento. Restituisce null se l'agente non ce l'ha fatta ma si può proseguire. */
  async function act(
    kind: CodeStep['kind'],
    provider: Provider,
    instruction: string,
    { tolerant = false, avoid, part }: { tolerant?: boolean; avoid?: string[]; part?: Split } = {},
  ): Promise<Outcome | null> {
    const id = `p${++counter}`;
    const solo = soloConfig(config, provider);
    const step: CodeStep = { id, kind, provider, model: solo.model, effort: solo.effort, status: 'running', split: part, startedAt: Date.now() };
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
        // Codex non conosce "chiede prima": quando arriva qui l'utente ha già dato il permesso (`mayWrite`).
        config: { ...solo, access: !WRITES.has(kind) ? 'read' : provider === 'openai' && !readOnly ? 'edit' : config.access },
        prompt: instruction,
        stage: kind,
        signal: linked,
        avoid,
        ask: (question) => ask({ ...question, by: provider }),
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
      let split: Split | undefined;
      const rewrite = () => emit({ type: 'item', item: { ...last!, status: 'done', text } as CodeItem });
      if (kind === 'review' || kind === 'agree') {
        ({ text, agrees } = parseVerdict(text));
        text ||= 'Va bene così.';
        rewrite();
      } else if (kind === 'split') {
        split = inside(config.folder, parseSplit(text));
        text = withoutSplit(text);
        rewrite();
      }
      finish({ status: 'done', agrees, ...(split && { split }) });
      return { text, items: local.items, agrees, split };
    } catch (e) {
      const error: AppError = linked.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
      finish({ status: 'error' });
      lastError = error;
      if (error.code === 'stopped' || (NEEDS_USER.has(error.code) && !tolerant)) throw new CouncilError(error);
      return null;
    }
  }

  /** Due interventi insieme. Se un problema ferma uno dei due, si ferma anche l'altro e si aspetta che abbia finito. */
  async function both<T>(a: Promise<T>, b: Promise<T>): Promise<[T, T]> {
    let first: unknown;
    const stop = (e: unknown) => {
      first ??= e;
      inner.abort();
      throw e;
    };
    const [ra, rb] = await Promise.allSettled([a.catch(stop), b.catch(stop)]);
    if (ra.status === 'rejected' || rb.status === 'rejected') throw first;
    return [ra.value, rb.value];
  }

  /** Il piano comune: chi coordina lo propone, l'altro lo approva o lo fa cambiare. Null se non si riesce a dividere. */
  async function decide(otherPlan: string): Promise<{ text: string; split: Split } | null> {
    const draft = await act('split', writer, prompts.split(prompt, otherPlan, partner), { tolerant: true });
    if (!draft?.split) {
      emit({ type: 'notice', text: `Non è stato possibile dividere il lavoro: lo fa tutto ${AGENT_NAME[writer]}.` });
      return null;
    }
    const plan = { text: draft.text, split: draft.split };
    if (!isShared(plan.split)) return plan; // tutto a uno solo: non c'è nulla su cui accordarsi
    const opinion = await act('agree', partner, prompts.agree(prompt, plan.text, plan.split, writer), { tolerant: true });
    if (!opinion) {
      emit({ type: 'notice', text: `${lastError!.message} ${AGENT_NAME[partner]} non ha potuto dire la sua sul piano.` });
      return plan;
    }
    if (opinion.agrees) return plan;
    const final = await act('split', writer, prompts.resplit(opinion.text, partner), { tolerant: true });
    return final?.split ? { text: final.text, split: final.split } : plan;
  }

  /** Codex non può chiedere permessi mentre lavora: se l'utente vuole essere interpellato, si chiede prima per tutta la sua parte. */
  async function mayWrite(provider: Provider, parts: string[]): Promise<boolean> {
    if (config.access !== 'ask' || provider !== 'openai') return true;
    const { allow } = await ask({
      by: provider,
      title: 'Posso fare la mia parte senza chiederti il permesso a ogni passaggio? Lavoro solo in questa cartella e senza internet.',
      detail: parts.join('\n'),
    });
    linked.throwIfAborted();
    return allow;
  }
  const describeParts = (split: Split, p: Provider) =>
    partsOf(split, p).map((x) => (x.files ? `${x.title}\n  ${x.files.join(', ')}` : x.title));

  const [own, others] = await both(
    act('plan', writer, prompts.plan(prompt, partner)),
    act('plan', partner, prompts.plan(prompt, writer)),
  );
  if (!own && !others) throw new CouncilError(lastError!);
  if (!own || !others) {
    emit({ type: 'notice', text: `${lastError!.message} Manca il piano di ${AGENT_NAME[own ? partner : writer]}.` });
  }

  if (readOnly) {
    if (!(await act('answer', writer, prompts.answer(prompt, others?.text, partner)))) throw new CouncilError(lastError!);
    return;
  }

  const plan = own && others ? await decide(others.text) : null;
  const before = await changes();
  /** Chi porta a termine il lavoro: l'altro lo controlla. */
  let lead = writer;
  let items: CodeItem[];
  let summary: string;

  /** Fa tutto uno solo. */
  async function alone(): Promise<Outcome> {
    // Il piano può affidare tutto all'altro.
    const only = plan?.split.parts[0]?.provider;
    if (only === partner && !isShared(plan!.split) && (await mayWrite(partner, describeParts(plan!.split, partner)))) lead = partner;
    const otherPlan = lead === writer ? others : plan;
    const done = await act('work', lead, prompts.work(prompt, otherPlan?.text, otherProvider(lead)));
    if (!done) throw new CouncilError(lastError!);
    return done;
  }

  /** Ognuno fa la sua parte, poi chi coordina le unisce. */
  async function divided({ text, split }: NonNullable<typeof plan>): Promise<Outcome> {
    const first = turnOrder(split, writer);
    const doPart = (p: Provider, turn: 'together' | 'first' | 'second', summary?: string) => {
      const q = otherProvider(p);
      const mine = filesOf(split, p);
      // Se lavorano a turno un file può passare di mano.
      const avoid = turn === 'together' ? filesOf(split, q).filter((f) => !covers(mine, f)) : [];
      return act('work', p, prompts.part(prompt, text, split, p, q, { turn, summary }), { tolerant: true, avoid, part: split });
    };
    const done: Partial<Record<Provider, Outcome | null>> = {};
    if (first) {
      const second = otherProvider(first);
      done[first] = await doPart(first, 'first');
      done[second] = await doPart(second, 'second', done[first]?.text);
    } else [done[writer], done[partner]] = await both(doPart(writer, 'together'), doPart(partner, 'together'));

    if (!done[writer] && !done[partner]) throw new CouncilError(lastError!);
    if (!done[writer]) lead = partner;
    const helper = otherProvider(lead);
    const missing = done[helper] ? [] : describeParts(split, helper);
    if (missing.length) {
      emit({ type: 'notice', text: `${lastError!.message} La parte di ${AGENT_NAME[helper]} la completa ${AGENT_NAME[lead]}.` });
      if (!(await mayWrite(lead, missing))) throw new CouncilError(lastError!);
    }
    const made = [...(done[lead]?.items ?? []), ...(done[helper]?.items ?? [])];
    const strays = first ? [] : editedFiles(done[helper]?.items ?? []).filter((f) => covers(filesOf(split, lead), f));
    const joined = await act(
      'join',
      lead,
      prompts.join(prompt, helper, {
        summary: done[helper]?.text,
        missing,
        strays,
        changes: describe(made, await changes(), !!before),
      }),
    );
    if (!joined) throw new CouncilError(lastError!);
    return { ...joined, items: [...made, ...joined.items] };
  }

  if (isShared(plan?.split ?? null)) {
    if (await mayWrite(partner, describeParts(plan!.split, partner))) ({ items, text: summary } = await divided(plan!));
    else {
      emit({ type: 'notice', text: `${AGENT_NAME[partner]} non ha il permesso di modificare i file: fa tutto ${AGENT_NAME[writer]}.` });
      ({ items, text: summary } = await alone());
    }
  } else ({ items, text: summary } = await alone());
  const reviewer = otherProvider(lead);

  for (let n = 1; n <= MAX_REVIEWS; n++) {
    const now = await changes();
    const edited = items.some((i) => i.kind === 'edit' && i.status === 'done');
    // Senza Git non si può sapere se un comando ha cambiato dei file: nel dubbio si controlla.
    const touched = edited || now !== before || (now === null && items.some((i) => i.kind === 'command'));
    if (!touched) return; // era una domanda: non c'è nulla da controllare

    const review = await act(
      'review',
      reviewer,
      prompts.review(prompt, lead, { summary, changes: describe(items, now, !!before), again: n > 1, last: n === MAX_REVIEWS }),
      { tolerant: true },
    );
    if (!review) {
      emit({ type: 'notice', text: `${lastError!.message} Il lavoro è fatto, ma ${AGENT_NAME[reviewer]} non l’ha controllato${n > 1 ? ' dopo le correzioni' : ''}.` });
      return;
    }
    if (review.agrees) return;

    const fixed = await act('fix', lead, prompts.fix(review.text, reviewer), { tolerant: true });
    if (!fixed) {
      emit({ type: 'notice', text: `${lastError!.message} Restano i problemi indicati nel controllo di ${AGENT_NAME[reviewer]}.` });
      return;
    }
    items.push(...fixed.items);
    summary = fixed.text;
  }
  emit({
    type: 'notice',
    text: `Dopo ${MAX_REVIEWS} controlli c’erano ancora osservazioni. ${AGENT_NAME[lead]} le ha esaminate, ma senza un altro controllo: dai un’occhiata alle modifiche.`,
  });
}

/** Gli agenti a volte scrivono i percorsi per intero. */
function inside(folder: string, split: Split | null): Split | undefined {
  if (!split) return undefined;
  const short = (f: string) => (f.startsWith(folder) && /[\\/]/.test(f[folder.length] ?? '/') ? f.slice(folder.length + 1) || '.' : f);
  return { ...split, parts: split.parts.map((p) => (p.files ? { ...p, files: p.files.map(short) } : p)) };
}

const changesIn = (items: CodeItem[]) => items.flatMap((i) => (i.kind === 'edit' && i.status === 'done' ? i.files : []));
const editedFiles = (items: CodeItem[]) => [...new Set(changesIn(items).map((f) => f.path))];

/** Cosa è cambiato, per chi controlla: con Git le righe esatte, altrimenti ciò che si sa dei file toccati. */
function describe(items: CodeItem[], git: string | null, dirty: boolean): string {
  const files = changesIn(items);
  const names = editedFiles(items);
  const list = names.length ? `File modificati: ${names.join(', ')}` : 'File modificati: non indicati.';
  if (git) {
    const note = dirty ? '\nQui sotto ci sono anche modifiche che esistevano già prima di questo lavoro.' : '';
    return `${list}${note}\n\n${clip(git, 60_000)}`;
  }
  const diffs = files.filter((f) => f.diff).map((f) => `${f.path}\n${f.diff}`);
  return `${list}${diffs.length ? `\n\n${clip(diffs.join('\n\n'), 60_000)}` : ''}`;
}
