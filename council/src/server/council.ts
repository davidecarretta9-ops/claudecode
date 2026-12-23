import { ONLY_FILES } from '@/lib/attachments';
import { BRAIN, estimateCost, HAND, lightEffort, modelOf, otherProvider as other, PROVIDER_NAME } from '@/lib/catalog';
import { isSimple } from '@/lib/task';
import { roughTokens } from '@/lib/tokens';
import { parseVerdict } from '@/lib/turn';
import type { AppError, Provider, Step, StepRole, Turn, TurnEvent, Usage } from '@/lib/types';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import { follow } from './follow';
import * as prompts from './prompts';
import type { Part } from './files';
import type { Caller, Exchange } from './providers';

/** Giri massimi dell'avvocato del diavolo: senza un limite due modelli testardi non smetterebbero mai. */
export const MAX_ROUNDS = 2;

/** Chi può cercare sul web: chi dà solo indicazioni non svolge il lavoro. */
const SEARCHES = new Set<StepRole>(['analysis', 'critique', 'review', 'revision', 'synthesis']);
/** A chi non risponde all'utente basta la fine della conversazione. */
const JUDGES = new Set<StepRole>(['split', 'criteria']);
const JUDGE_HISTORY = 2;

interface Deps {
  turn: Turn;
  history: Exchange[];
  /** Allegati della domanda. */
  parts?: Part[];
  call: Caller;
  emit: (ev: TurnEvent) => void;
  signal: AbortSignal;
}

/**
 * Conduce la discussione tra i due modelli.
 *
 *   Fase 1  analisi indipendente, in parallelo, oppure le indicazioni di Claude in poche righe (Claude pensa, ChatGPT fa)
 *   Fase 2  confronto incrociato (dibattito), critica e correzione a giri (avvocato del diavolo)
 *   Fase 3  un solo modello scrive la risposta finale
 *
 * Non conosce né database né rete: riceve `call` per parlare con i modelli ed `emit`
 * per raccontare cosa succede. Per questo si può provare senza chiavi API.
 */
export async function deliberate({ turn, history, parts, call, emit, signal }: Deps): Promise<void> {
  const { config } = turn;
  const question = turn.question || ONLY_FILES;
  // Se un errore ferma la discussione, questo interrompe anche l'altro modello ancora al lavoro.
  const inner = new AbortController();
  const linked = AbortSignal.any([signal, inner.signal]);
  let counter = 0;
  let lastError: AppError | undefined;

  /** Un intervento. Restituisce null se il modello non ce l'ha fatta ma si può proseguire. */
  async function speak(
    phase: Step['phase'],
    role: StepRole,
    provider: Provider,
    instruction: string,
    opts: { round?: number; tolerant?: boolean; native?: boolean } = {},
  ): Promise<{ id: string; text: string; agrees?: boolean } | null> {
    const { model, effort: chosen } = modelOf(config, provider);
    const past = JUDGES.has(role) && JUDGE_HISTORY;
    // Le indicazioni sono brevi: lo sforzo scelto dall'utente serve a chi lavora.
    const effort = role === 'split' ? lightEffort(chosen) : chosen;
    const id = `s${++counter}`;
    const startedAt = Date.now();
    emit({
      type: 'step_start',
      step: { id, phase, role, provider, model, effort, status: 'running', text: '', startedAt, talk: roughTokens(instruction.length) },
    });
    const counted = follow((usage) => !linked.aborted && emit({ type: 'usage', id, usage }));
    const priced = (usage: Usage) => ({ usage, cost: turn.demo || turn.plan ? 0 : estimateCost(provider, model, usage) });
    try {
      linked.throwIfAborted();
      const res = await call({
        provider,
        model,
        effort,
        role,
        round: opts.round,
        web: SEARCHES.has(role),
        system: opts.native ? prompts.NATIVE : prompts.SYSTEM,
        history: past ? history.slice(-past) : history,
        question,
        parts,
        instruction,
        signal: linked,
        onUsage: counted.set,
        onText: (text) => {
          if (!linked.aborted) emit({ type: 'delta', id, text });
        },
      });
      const verdict: { text: string; agrees?: boolean } = role === 'review' ? parseVerdict(res.text) : { text: res.text };
      emit({
        type: 'step_done',
        id,
        patch: {
          ...verdict,
          ...priced(res.usage),
          truncated: res.truncated || undefined,
          servedBy: res.servedBy,
          ms: Date.now() - startedAt,
        },
      });
      return { id, ...verdict };
    } catch (e) {
      const error: AppError = linked.aborted
        ? { code: 'stopped', message: 'Intervento interrotto.' }
        : toAppError(e, provider);
      emit({ type: 'step_error', id, error, ms: Date.now() - startedAt, ...(counted.usage && priced(counted.usage)) });
      lastError = error;
      if (error.code === 'stopped' || (NEEDS_USER.has(error.code) && !opts.tolerant)) throw new CouncilError(error);
      return null;
    }
  }

  /** Due interventi insieme. Se uno ferma la discussione, aspetta che si fermi anche l'altro. */
  async function both<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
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

  /** Fase 3. Se chi deve scrivere non risponde, prova l'altro. */
  async function write(
    writer: Provider,
    backup: Provider | null,
    material: prompts.Material[],
    unresolved = false,
  ) {
    const instruction = prompts.synthesis(material, unresolved);
    if (await speak(3, 'synthesis', writer, instruction, { tolerant: true })) return;
    if (backup) {
      emit({
        type: 'notice',
        text: `${PROVIDER_NAME[writer]} non è riuscito a scrivere la risposta finale: la scrive ${PROVIDER_NAME[backup]}.`,
      });
      if (await speak(3, 'synthesis', backup, instruction, { tolerant: true })) return;
    }
    throw new CouncilError(lastError!);
  }

  /** Percorso di riserva: un solo modello disponibile, che verifica da solo il proprio lavoro. */
  async function alone(provider: Provider, proposal: string) {
    emit({
      type: 'notice',
      text: `${lastError!.message} Questa risposta si basa solo su ${PROVIDER_NAME[provider]}.`,
    });
    const check = await speak(2, 'critique', provider, prompts.selfCritique(proposal));
    await write(provider, null, [
      { tag: 'proposta', text: proposal },
      ...(check ? [{ tag: 'critica' as const, text: check.text }] : []),
    ]);
  }

  async function debate(writer: Provider) {
    const [o, a] = await both(
      speak(1, 'analysis', 'openai', prompts.analysis()),
      speak(1, 'analysis', 'anthropic', prompts.analysis()),
    );
    if (!o && !a) throw new CouncilError(lastError!);
    if (!o || !a) return alone(o ? 'openai' : 'anthropic', (o ?? a)!.text);

    const [co, ca] = await both(
      speak(2, 'critique', 'openai', prompts.critique(o.text, a.text)),
      speak(2, 'critique', 'anthropic', prompts.critique(a.text, o.text)),
    );
    if (!co || !ca) {
      emit({ type: 'notice', text: 'Il confronto è incompleto: almeno una critica non è arrivata.' });
    }
    await write(writer, other(writer), [
      { tag: 'proposta', text: o.text },
      { tag: 'proposta', text: a.text },
      ...[co, ca].filter((c) => c !== null).map((c) => ({ tag: 'critica' as const, text: c.text })),
    ]);
  }

  /** Claude dice in poche righe come procedere, ChatGPT fa tutto il lavoro. Se uno dei due manca, prosegue l'altro. */
  async function guided() {
    let instruction = '';
    if (parts?.length || !isSimple(turn.question)) {
      const note = await speak(1, 'split', BRAIN, prompts.guide(), { tolerant: true });
      if (note?.text.trim()) instruction = prompts.guided(note.text.trim());
      else emit({ type: 'notice', text: `${note ? '' : `${lastError!.message} `}${PROVIDER_NAME[HAND]} lavora senza le indicazioni di ${PROVIDER_NAME[BRAIN]}.` });
    }
    const reply = (p: Provider) => speak(3, 'synthesis', p, instruction, { tolerant: true, native: true });
    if (await reply(HAND)) return;
    emit({ type: 'notice', text: `${lastError!.message} Risponde ${PROVIDER_NAME[BRAIN]}.` });
    if (!(await reply(BRAIN))) throw new CouncilError(lastError!);
  }

  async function devil(proposer: Provider) {
    const critic = other(proposer);
    const [first, criteria] = await both(
      speak(1, 'analysis', proposer, prompts.analysis()),
      speak(1, 'criteria', critic, prompts.criteria()),
    );
    if (!first && !criteria) throw new CouncilError(lastError!);
    if (!criteria) return alone(proposer, first!.text);
    if (!first) {
      const rescue = await speak(1, 'analysis', critic, prompts.analysis());
      if (!rescue) throw new CouncilError(lastError!);
      return alone(critic, rescue.text);
    }

    let proposal = first.text;
    let criticism: string | null = null;
    let agreed = false;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const last = round === MAX_ROUNDS;
      const review = await speak(2, 'review', critic, prompts.review(criteria.text, proposal, criticism, last), {
        round,
      });
      if (!review) {
        emit({ type: 'notice', text: `${PROVIDER_NAME[critic]} non ha completato la verifica.` });
        break;
      }
      criticism = review.text;
      agreed = !!review.agrees;
      if (agreed) break;
      if (last) {
        emit({ type: 'notice', text: `Dopo ${MAX_ROUNDS} giri i due modelli non concordano su tutto.` });
        break;
      }
      const revised = await speak(2, 'revision', proposer, prompts.revision(proposal, criticism), { round });
      if (!revised) {
        emit({ type: 'notice', text: `${PROVIDER_NAME[proposer]} non ha completato la correzione.` });
        break;
      }
      proposal = revised.text;
    }
    await write(
      proposer,
      critic,
      [{ tag: 'proposta', text: proposal }, ...(criticism ? [{ tag: 'critica' as const, text: criticism }] : [])],
      !agreed,
    );
  }

  const start = Date.now();
  try {
    // Le vecchie chat possono avere ancora la scelta automatica.
    const writer = config.writer === 'auto' ? HAND : config.writer;
    await { split: guided, debate, devil }[config.mode](writer);
    emit({ type: 'end', status: 'done', ms: Date.now() - start });
  } catch (e) {
    const stopped = signal.aborted;
    if (!(e instanceof CouncilError)) console.error(e);
    const error: AppError = stopped
      ? { code: 'stopped', message: 'Discussione interrotta.' }
      : e instanceof CouncilError
        ? e.app
        : { code: 'internal', message: 'Errore imprevisto durante la discussione. Riprova.' };
    emit({ type: 'end', status: stopped ? 'stopped' : 'error', error, ms: Date.now() - start });
  }
}
