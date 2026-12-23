import { AGENT_NAME, soloConfig, type CodeConfig, type CodeItem, type CodeStep } from '@/lib/code';
import { lightEffort, lightModel, otherProvider, quickModel } from '@/lib/catalog';
import { evenSplit, isShared, parseOpinion, partsOf, type Split } from '@/lib/split';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import type { Brief } from './code-brief';
import * as prompts from './code-prompts';
import { addUsage } from '@/lib/tokens';
import { inside, recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';

/** La parte di chi aiuta a rispondere, se non è stata decisa. */
const QUESTION = 'Cosa serve per rispondere bene, e dove è facile sbagliare';

interface Deps {
  config: CodeConfig;
  brief: Pick<Brief, 'prompt' | 'by' | 'split'>;
  signal: AbortSignal;
  /** Avvia l'agente giusto, con la sua chiave e la sua memoria. */
  run: (provider: Provider, call: StageCall) => ReturnType<Agent>;
  emit: StageCall['emit'];
  ask: StageCall['ask'];
}

interface Outcome {
  text: string;
  /** Solo per 'agree'. */
  agrees?: boolean;
  /** Solo per 'agree', se ha cambiato la divisione. */
  split?: Split;
}

/**
 * Claude Agent e Codex insieme. Nessuno rifà o ricontrolla il lavoro dell'altro.
 *
 *   accordo       chi ha preparato il prompt ha già proposto una soluzione: l'altro la approva o la cambia, una volta sola
 *   metà a testa  il primo fa la sua parte, il secondo parte da lì, fa la propria e prova l'insieme una volta
 *   una domanda   uno studia una parte, l'altro il resto e risponde
 */
export async function workTogether({ config, brief, signal, run, emit, ask }: Deps): Promise<void> {
  const writer = config.provider;
  const partner = otherProvider(writer);
  const readOnly = config.access === 'read';
  const inner = new AbortController();
  const linked = AbortSignal.any([signal, inner.signal]);
  let usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let cost = 0;
  let counter = 0;
  let lastError: AppError | undefined;

  const WRITES = new Set<CodeStep['kind']>(['work', 'join']);

  /** Chi ha già la richiesta nella sua memoria. Nel cloud ogni intervento riparte da zero. */
  const knows = new Set<Provider>(brief.by && [brief.by]);
  const requestFor = (p: Provider) => (knows.has(p) && !config.cloud ? prompts.KNOWN : brief.prompt);

  /** Un intervento. Restituisce null se l'agente non ce l'ha fatta ma si può proseguire. */
  async function act(
    kind: CodeStep['kind'],
    provider: Provider,
    instruction: string,
    { tolerant = false, part }: { tolerant?: boolean; part?: Split } = {},
  ): Promise<Outcome | null> {
    const id = `p${++counter}`;
    const chosen = soloConfig(config, provider);
    // Lo sforzo scelto serve a chi scrive il codice e la risposta: organizzare costa meno.
    const light = WRITES.has(kind) || kind === 'answer' ? chosen : { ...chosen, effort: lightEffort(chosen.effort) };
    // Chi approva il piano ha già tutto davanti: basta il modello più leggero, senza i ricordi della sessione.
    const fresh = kind === 'agree';
    const solo = fresh ? { ...light, model: quickModel(provider, chosen.model, chosen.effort) ?? lightModel(provider, chosen.model) } : light;
    const step: CodeStep = { id, kind, provider, model: solo.model, effort: solo.effort, status: 'running', split: part, startedAt: Date.now() };
    const finish = (patch: Partial<CodeStep>) => emit({ type: 'step', step: { ...step, ...patch, ms: Date.now() - step.startedAt } });
    emit({ type: 'step', step });

    const record = recordStep(id, linked, emit, (more, price) => {
      usage = addUsage(usage, more);
      cost += price;
      emit({ type: 'usage', usage, cost });
    });
    try {
      linked.throwIfAborted();
      await run(provider, {
        config: { ...solo, access: WRITES.has(kind) ? config.access : 'read' },
        prompt: instruction,
        stage: kind,
        signal: linked,
        ...(fresh && { fresh }),
        ask: (question) => ask({ ...question, by: provider }),
        emit: record.emit,
      });
      linked.throwIfAborted();
      const last = record.result();
      if (!fresh) knows.add(provider);
      let text = last?.text ?? '';
      if (!text) throw new CouncilError({ code: 'internal', provider, message: `${AGENT_NAME[provider]} ha finito senza scrivere nulla.` });
      let agrees: boolean | undefined;
      let split: Split | undefined;
      if (kind === 'agree') {
        const own = parseOpinion(text);
        ({ text, agrees } = own);
        text ||= 'Va bene così.';
        split = inside(config.folder, own.split ?? null);
        emit({ type: 'item', item: { ...last!, status: 'done', text } as CodeItem });
      }
      finish({ status: 'done', agrees, ...(split && { split }) });
      return { text, agrees, split };
    } catch (e) {
      const error: AppError = linked.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
      finish({ status: 'error' });
      lastError = error;
      if (error.code === 'stopped' || (NEEDS_USER.has(error.code) && !tolerant)) throw new CouncilError(error);
      return null;
    }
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

  if (readOnly) {
    const own = brief.split ? partsOf(brief.split, partner).map((p) => p.title) : [];
    // Solo se chi prepara ha detto che basta una frase risponde uno solo.
    const points = own.length || brief.split?.parts.length === 0 ? own : [QUESTION];
    const opinion = points.length ? await act('plan', partner, prompts.opinion(requestFor(partner), points, writer), { tolerant: true }) : null;
    if (points.length && !opinion) emit({ type: 'notice', text: `${lastError!.message} Manca il parere di ${AGENT_NAME[partner]}.` });
    if (!(await act('answer', writer, prompts.answer(requestFor(writer), opinion?.text, partner, !!points.length)))) throw new CouncilError(lastError!);
    return;
  }

  /** Se tutto è finito a uno solo, o non si è capito, si divide comunque: prima la modifica, poi chi la completa. */
  const inTwo = (s?: Split): Split => {
    if (isShared(s ?? null)) return s!;
    const first = s?.parts[0]?.provider ?? writer;
    return { ...evenSplit(first, s?.parts.map((p) => p.title).join('; ') || 'Fare la modifica principale', 'Completare i casi particolari e provare il risultato'), first };
  };

  /** Una domanda, oppure l'altro non ha il permesso di modificare i file. */
  async function alone(plan = '', opinion?: string) {
    if (!(await act('work', writer, prompts.work([requestFor(writer), plan].filter(Boolean).join('\n\n'), opinion)))) throw new CouncilError(lastError!);
  }

  if (brief.split?.parts.length === 0) {
    const opinion = brief.split.ready ? null : await act('plan', partner, prompts.opinion(requestFor(partner), [QUESTION], writer), { tolerant: true });
    return alone('', opinion?.text);
  }

  let split = inTwo(brief.split);
  /** Cosa è cambiato rispetto al prompt preparato, dopo le osservazioni dell'altro. */
  let changed = '';
  // Nel cloud ogni intervento è un avvio completo: lì vale il piano di chi ha preparato il lavoro.
  if (brief.by && !config.cloud) {
    const opinion = await act('agree', otherProvider(brief.by), prompts.agree(brief.prompt, split, brief.by), { tolerant: true });
    if (opinion && !opinion.agrees) {
      changed = opinion.text;
      if (opinion.split) split = { ...opinion.split, first: opinion.split.first ?? split.first };
    }
  }

  if (!(await mayWrite(partner, describeParts(split, partner)))) {
    emit({ type: 'notice', text: `${AGENT_NAME[partner]} non ha il permesso di modificare i file: fa tutto ${AGENT_NAME[writer]}.` });
    return alone(changed);
  }

  const first = split.first ?? writer;
  const second = otherProvider(first);
  const close = (p: Provider, s: Split, summary?: string) =>
    act('join', p, prompts.part(requestFor(p), changed, s, p, otherProvider(p), { closes: true, summary }), { tolerant: true, part: s });
  /** Chi resta prende anche le parti dell'altro. */
  const takeOver = async (p: Provider, parts: Split['parts']) => {
    const lost = otherProvider(p);
    emit({ type: 'notice', text: `${lastError!.message} La parte di ${AGENT_NAME[lost]} la completa ${AGENT_NAME[p]}.` });
    if (!(await mayWrite(p, describeParts(split, lost)))) throw new CouncilError(lastError!);
    if (!(await close(p, { parts: parts.map((x) => ({ ...x, provider: p })) }))) throw new CouncilError(lastError!);
  };

  const done = await act('work', first, prompts.part(requestFor(first), changed, split, first, second), { tolerant: true, part: split });
  if (!done) return takeOver(second, split.parts);
  if (!(await close(second, split, done.text))) await takeOver(first, partsOf(split, second));
}
