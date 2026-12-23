import { AGENT_NAME, soloConfig, type CodeConfig, type CodeItem, type CodeStep } from '@/lib/code';
import { lightEffort, otherProvider } from '@/lib/catalog';
import { covers, filesOf, isShared, parseOpinion, partsOf, turnOrder, type Split } from '@/lib/split';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import type { Brief } from './code-brief';
import * as prompts from './code-prompts';
import { addUsage, roughTokens } from '@/lib/tokens';
import { inside, recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import { follow } from './follow';

interface Deps {
  config: CodeConfig;
  /** Le parole dell'utente, con l'elenco degli allegati. */
  request: string;
  brief: Pick<Brief, 'plan' | 'by' | 'split'>;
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
 * Claude Agent e Codex insieme. Council passa a tutti e due le parole dell'utente e nient'altro che il piano.
 *
 *   uno solo      il lavoro non si divide: lo fa il più adatto, come se fosse aperto da solo
 *   accordo       chi ha preparato il prompt ha già proposto una soluzione: l'altro la approva o la cambia, una volta sola
 *   metà a testa  lavorano nello stesso momento, ognuno sui suoi file. Poi chi non ha preparato il lavoro prova l'insieme una volta
 *   a turno       solo se servono gli stessi file: il secondo parte dal lavoro del primo e prova l'insieme
 *   una domanda   ognuno risponde a una metà, nello stesso momento
 */
export async function workTogether({ config, request, brief, signal, run, emit, ask }: Deps): Promise<void> {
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

  /** Un intervento. Restituisce null se l'agente non ce l'ha fatta ma si può proseguire. */
  async function act(
    kind: CodeStep['kind'],
    provider: Provider,
    instruction: string,
    { tolerant = false, avoid, part }: { tolerant?: boolean; avoid?: string[]; part?: Split } = {},
  ): Promise<Outcome | null> {
    const id = `p${++counter}`;
    const chosen = soloConfig(config, provider);
    // Chi approva il piano ha già tutto davanti: basta poco sforzo, senza i ricordi della sessione.
    const fresh = kind === 'agree';
    const solo = fresh ? { ...chosen, effort: lightEffort(chosen.effort) } : chosen;
    const step: CodeStep = { id, kind, provider, model: solo.model, effort: solo.effort, status: 'running', split: part, talk: roughTokens(instruction.length - request.length), startedAt: Date.now() };
    const counted = follow((now) => !linked.aborted && emit({ type: 'step', step: { ...step, usage: now } }));
    const finish = (patch: Partial<CodeStep>) => emit({ type: 'step', step: { ...step, usage: counted.usage, ...patch, ms: Date.now() - step.startedAt } });
    emit({ type: 'step', step });

    const record = recordStep(id, linked, emit, (more, price) => {
      counted.usage = more;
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
        onUsage: counted.set,
      });
      linked.throwIfAborted();
      const last = record.result();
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

  /** Domande separate: due risposte già pronte per l'utente, messe una dopo l'altra senza farle riscrivere. */
  async function reply(split: Split) {
    const half = (p: Provider, s: Split, opens: boolean) => act('plan', p, prompts.half(request, brief.plan, s, p, opens), { tolerant: true, part: s });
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

  /** Un lavoro solo: chi lo fa riceve le parole dell'utente e nient'altro. Se non ce la fa, prova l'altro. */
  async function alone(p: Provider) {
    if (!readOnly && !(await mayWrite(p, [request]))) p = otherProvider(p);
    const go = (who: Provider) => act(readOnly ? 'answer' : 'work', who, request, { tolerant: true });
    if (await go(p)) return;
    const other = otherProvider(p);
    if (!readOnly && !(await mayWrite(other, [request]))) throw new CouncilError(lastError!);
    emit({ type: 'notice', text: `${lastError!.message} Continua ${AGENT_NAME[other]}.` });
    // Il primo può aver già modificato qualcosa.
    const left = readOnly ? request : `${request}\n\n(${AGENT_NAME[p]} aveva cominciato questo lavoro ma si è fermato: guarda nei file cosa c’è già.)`;
    if (!(await act(readOnly ? 'answer' : 'work', other, left, { tolerant: true }))) throw new CouncilError(lastError!);
  }

  if (!brief.split || !isShared(brief.split)) return alone(brief.split?.parts[0]?.provider ?? writer);
  if (readOnly) return reply(brief.split);

  let split = brief.split;
  let plan = brief.plan;
  // Nel cloud ogni intervento è un avvio completo: lì vale il piano di chi ha preparato il lavoro.
  if (brief.by && !config.cloud) {
    const opinion = await act('agree', otherProvider(brief.by), prompts.agree(request, plan, split, brief.by), { tolerant: true });
    if (opinion && !opinion.agrees) {
      plan = [plan, opinion.text].filter(Boolean).join('\n\n');
      split = opinion.split ?? split;
    }
  }

  if (!(await mayWrite(partner, describeParts(split, partner)))) {
    emit({ type: 'notice', text: `${AGENT_NAME[partner]} non ha il permesso di modificare i file: fa tutto ${AGENT_NAME[writer]}.` });
    return alone(writer);
  }

  const doPart = (p: Provider, turn: prompts.Turn, s = split, summary?: string) => {
    const mine = filesOf(s, p);
    // Se lavorano a turno un file può passare di mano.
    const avoid = turn === 'together' ? filesOf(s, otherProvider(p)).filter((f) => !covers(mine, f)) : [];
    const kind = turn === 'last' ? 'join' : 'work';
    return act(kind, p, prompts.part(request, plan, s, p, otherProvider(p), turn, summary), { tolerant: true, avoid, part: s });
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
  // Le due parti non sono mai state provate insieme: lo fa una volta sola chi non ha
  // preparato il lavoro. Così nessuno dei due ha un passaggio pesante in più.
  const close = (p: Provider, other: string) => act('join', p, prompts.close(request, otherProvider(p), other), { tolerant: true });
  const said = { [writer]: mine.text, [partner]: theirs.text } as Record<Provider, string>;
  const closer = otherProvider(brief.by ?? partner);
  if (!(await close(closer, said[otherProvider(closer)])) && !(await close(otherProvider(closer), said[closer]))) throw new CouncilError(lastError!);
}
