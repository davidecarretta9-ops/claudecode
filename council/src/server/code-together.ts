import { AGENT_NAME, soloConfig, type CodeConfig, type CodeItem, type CodeStep } from '@/lib/code';
import { lightEffort, lightModel, otherProvider, quickModel } from '@/lib/catalog';
import { covers, evenSplit, filesOf, isShared, parseOpinion, partsOf, turnOrder, type Split } from '@/lib/split';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import type { Brief } from './code-brief';
import * as prompts from './code-prompts';
import { addUsage } from '@/lib/tokens';
import { inside, recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';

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
 *   metà a testa  lavorano nello stesso momento, ognuno sui suoi file. Poi chi non ha preparato il lavoro prova l'insieme una volta
 *   a turno       solo se servono gli stessi file: il secondo parte dal lavoro del primo e prova l'insieme
 *   una domanda   ognuno risponde a una metà, nello stesso momento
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
    { tolerant = false, avoid, part, brisk = false }: { tolerant?: boolean; avoid?: string[]; part?: Split; brisk?: boolean } = {},
  ): Promise<Outcome | null> {
    const id = `p${++counter}`;
    const chosen = soloConfig(config, provider);
    // Lo sforzo scelto serve a chi scrive il codice e la risposta: organizzare e provare costano meno.
    const light = !brisk && kind !== 'agree' ? chosen : { ...chosen, effort: lightEffort(chosen.effort) };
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
        avoid,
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

  /** I due insieme, ognuno con il suo intervento. Se il lavoro si ferma si aspetta che abbiano smesso entrambi. */
  async function both(run: (p: Provider) => Promise<Outcome | null>): Promise<[Outcome | null, Outcome | null]> {
    const [a, b] = await Promise.allSettled([run(writer), run(partner)]);
    if (a.status === 'rejected') throw a.reason;
    if (b.status === 'rejected') throw b.reason;
    return [a.value, b.value];
  }
  const lost = (who: Provider) =>
    emit({ type: 'notice', text: `${lastError!.message} La parte di ${AGENT_NAME[who]} la completa ${AGENT_NAME[otherProvider(who)]}.` });
  const handTo = (p: Provider, parts: Split['parts']): Split => ({ parts: parts.map((x) => ({ ...x, provider: p })) });

  /** Una domanda: due metà già pronte per l'utente, messe una dopo l'altra senza farle riscrivere. */
  async function reply(split: Split) {
    const half = (p: Provider, s: Split, opens: boolean) => act('plan', p, prompts.half(requestFor(p), s, p, opens), { tolerant: true, part: s });
    let [mine, theirs] = await both((p) => half(p, split, p === writer));
    if (!mine && !theirs) throw new CouncilError(lastError!);
    if (!mine) {
      lost(writer);
      mine = await half(partner, handTo(partner, partsOf(split, writer)), true);
    } else if (!theirs) {
      lost(partner);
      theirs = await half(writer, handTo(writer, partsOf(split, partner)), false);
    }
    if (!mine || !theirs) throw new CouncilError(lastError!);
    const id = `p${++counter}`;
    const { model, effort } = soloConfig(config, writer);
    emit({ type: 'step', step: { id, kind: 'answer', provider: writer, model, effort, status: 'done', startedAt: Date.now(), ms: 0, joined: true } });
    emit({ type: 'item', item: { id: `${id}/1`, step: id, kind: 'text', status: 'done', text: `${mine.text.trim()}\n\n${theirs.text.trim()}` } });
  }

  const question = readOnly || brief.split?.parts.length === 0;
  if (question && !brief.split?.ready) {
    return reply(isShared(brief.split ?? null) ? brief.split! : evenSplit(writer, 'La risposta principale', 'I casi particolari e dove è facile sbagliare'));
  }
  if (readOnly) {
    if (!(await act('answer', writer, prompts.answer(requestFor(writer))))) throw new CouncilError(lastError!);
    return;
  }

  /** Se tutto è finito a uno solo, o non si è capito, si divide comunque: chi completa la modifica aspetta che ci sia. */
  const inTwo = (s?: Split): Split => {
    if (isShared(s ?? null)) return s!;
    const first = s?.parts[0]?.provider ?? writer;
    return { ...evenSplit(first, s?.parts.map((p) => p.title).join('; ') || 'Fare la modifica principale', 'Completare i casi particolari e provare il risultato'), first };
  };

  /** Una domanda, oppure l'altro non ha il permesso di modificare i file. */
  async function alone(plan = '') {
    if (!(await act('work', writer, prompts.work([requestFor(writer), plan].filter(Boolean).join('\n\n'))))) throw new CouncilError(lastError!);
  }

  if (question) return alone();

  let split = inTwo(brief.split);
  /** Cosa è cambiato rispetto al prompt preparato, dopo le osservazioni dell'altro. */
  let changed = '';
  // Nel cloud ogni intervento è un avvio completo: lì vale il piano di chi ha preparato il lavoro.
  if (brief.by && !config.cloud) {
    const opinion = await act('agree', otherProvider(brief.by), prompts.agree(brief.prompt, split, brief.by), { tolerant: true });
    if (opinion && !opinion.agrees) {
      changed = opinion.text;
      split = opinion.split ?? split;
    }
  }

  if (!(await mayWrite(partner, describeParts(split, partner)))) {
    emit({ type: 'notice', text: `${AGENT_NAME[partner]} non ha il permesso di modificare i file: fa tutto ${AGENT_NAME[writer]}.` });
    return alone(changed);
  }

  const doPart = (p: Provider, turn: prompts.Turn, s = split, summary?: string) => {
    const mine = filesOf(s, p);
    // Se lavorano a turno un file può passare di mano.
    const avoid = turn === 'together' ? filesOf(s, otherProvider(p)).filter((f) => !covers(mine, f)) : [];
    const kind = turn === 'last' ? 'join' : 'work';
    return act(kind, p, prompts.part(requestFor(p), changed, s, p, otherProvider(p), turn, summary), { tolerant: true, avoid, part: s });
  };
  /** Chi resta completa ciò che manca, prova e scrive il resoconto. */
  const takeOver = async (p: Provider, parts: Split['parts']) => {
    lost(otherProvider(p));
    if (!(await mayWrite(p, describeParts(split, otherProvider(p))))) throw new CouncilError(lastError!);
    if (!(await doPart(p, 'last', handTo(p, parts)))) throw new CouncilError(lastError!);
  };

  const first = turnOrder(split, writer);
  if (first) {
    const second = otherProvider(first);
    const done = await doPart(first, 'first');
    if (!done) return takeOver(second, split.parts);
    if (!(await doPart(second, 'last', split, done.text))) await takeOver(first, partsOf(split, second));
    return;
  }

  const [mine, theirs] = await both((p) => doPart(p, 'together'));
  if (!mine && !theirs) throw new CouncilError(lastError!);
  if (!mine) return takeOver(partner, partsOf(split, writer));
  if (!theirs) return takeOver(writer, partsOf(split, partner));
  // Le due parti non sono mai state provate insieme: lo fa una volta sola, con poco sforzo, chi non ha
  // preparato il lavoro. Così nessuno dei due ha un passaggio pesante in più.
  const close = (p: Provider, other: string) => act('join', p, prompts.close(requestFor(p), otherProvider(p), other), { tolerant: true, brisk: true });
  const said = { [writer]: mine.text, [partner]: theirs.text } as Record<Provider, string>;
  const closer = otherProvider(brief.by ?? partner);
  if (!(await close(closer, said[otherProvider(closer)])) && !(await close(otherProvider(closer), said[closer]))) throw new CouncilError(lastError!);
}
