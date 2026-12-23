import { ONLY_FILES } from '@/lib/attachments';
import { estimateCost, lightEffort, lightModel, modelOf, PROVIDER_NAME, quickModel } from '@/lib/catalog';
import { evenSplit, isShared, parseOpinion, parseSplit, partsOf, withoutSplit, type Split } from '@/lib/split';
import { chooseWriter } from '@/lib/task';
import type { Behind } from '@/lib/tokens';
import { parseVerdict } from '@/lib/turn';
import type { AppError, Provider, Step, StepRole, Turn, TurnEvent } from '@/lib/types';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import * as prompts from './prompts';
import type { Part } from './files';
import type { Caller, Exchange } from './providers';

/** Giri massimi dell'avvocato del diavolo: senza un limite due modelli testardi non smetterebbero mai. */
export const MAX_ROUNDS = 2;

/** Interventi brevi: lo sforzo scelto dall'utente serve a chi risolve e a chi scrive. */
const LIGHT = new Set<StepRole>(['split', 'agree', 'criteria']);
/** Chi valuta un testo già scritto vede solo la fine della conversazione. */
const JUDGES = new Set<StepRole>(['agree', 'criteria']);
const JUDGE_HISTORY = 1;
/** Dividere e approvare sono scelte semplici: basta il modello più leggero, se l'utente non ha chiesto uno sforzo alto. */
const QUICK = new Set<StepRole>(['split', 'agree']);
/** Chi aiuta ha già il piano, che riporta ciò che conta dei messaggi precedenti. */
const HELPER_HISTORY = 2;

/** Una risposta immediata più lunga di così era un lavoro da dividere. */
const SHORT = 400;

const other = (p: Provider): Provider => (p === 'openai' ? 'anthropic' : 'openai');

interface Deps {
  /** Chi oggi ha lavorato meno, se c'è differenza. */
  behind?: Behind | null;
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
 *   Fase 1  analisi indipendente, in parallelo, oppure subito la risposta o un piano comune (lavoro diviso)
 *   Fase 2  confronto incrociato (dibattito), critica e correzione a giri (avvocato del diavolo)
 *           oppure ognuno la sua parte nello stesso momento, senza rifare o ricontrollare quella dell'altro (lavoro diviso)
 *   Fase 3  un solo modello scrive la risposta finale, oppure le due parti una dopo l'altra (lavoro diviso)
 *
 * Non conosce né database né rete: riceve `call` per parlare con i modelli ed `emit`
 * per raccontare cosa succede. Per questo si può provare senza chiavi API.
 */
export async function deliberate({ turn, history, parts, behind, call, emit, signal }: Deps): Promise<void> {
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
    opts: { round?: number; tolerant?: boolean; split?: Split; past?: number } = {},
  ): Promise<{ id: string; text: string; agrees?: boolean; split?: Split; truncated?: boolean } | null> {
    const { model: picked, effort: chosen } = modelOf(config, provider);
    const past = JUDGES.has(role) ? JUDGE_HISTORY : opts.past;
    // Per organizzare e controllare basta un modello meno costoso.
    const model = (QUICK.has(role) && quickModel(provider, picked, chosen)) || (LIGHT.has(role) ? lightModel(provider, picked) : picked);
    const effort = LIGHT.has(role) ? lightEffort(chosen) : chosen;
    const id = `s${++counter}`;
    const startedAt = Date.now();
    emit({
      type: 'step_start',
      step: { id, phase, role, provider, model, effort, status: 'running', text: '', startedAt, split: opts.split },
    });
    try {
      linked.throwIfAborted();
      const res = await call({
        provider,
        model,
        effort,
        role,
        round: opts.round,
        system: prompts.SYSTEM,
        history: past ? history.slice(-past) : history,
        question,
        parts,
        instruction,
        signal: linked,
        onText: (text) => {
          if (!linked.aborted) emit({ type: 'delta', id, text });
        },
      });
      const verdict: { text: string; agrees?: boolean; split?: Split } =
        role === 'review'
          ? parseVerdict(res.text)
          : role === 'agree'
            ? parseOpinion(res.text)
          : role === 'split'
            ? { text: withoutSplit(res.text), split: parseSplit(res.text) ?? undefined }
            : { text: res.text };
      emit({
        type: 'step_done',
        id,
        patch: {
          ...verdict,
          usage: res.usage,
          cost: turn.demo || turn.plan ? 0 : estimateCost(provider, model, res.usage),
          truncated: res.truncated || undefined,
          servedBy: res.servedBy,
          ms: Date.now() - startedAt,
        },
      });
      return { id, ...verdict, truncated: res.truncated || undefined };
    } catch (e) {
      const error: AppError = linked.aborted
        ? { code: 'stopped', message: 'Intervento interrotto.' }
        : toAppError(e, provider);
      emit({ type: 'step_error', id, error, ms: Date.now() - startedAt });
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

  /** Un testo già scritto diventa la risposta finale: non serve pagare qualcuno per riscriverlo. */
  const promote = (id: string) => emit({ type: 'step_done', id, patch: { role: 'synthesis', phase: 3 } });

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

  /**
   * Ognuno scrive la sua metà della risposta, nello stesso momento. Le due metà sono già pronte per l'utente:
   * metterle una dopo l'altra non costa nulla, farle riscrivere a uno dei due sì.
   */
  async function together(coordinator: Provider, text: string, split: Split) {
    const helper = other(coordinator);
    /** `by` è diverso da `owner` quando lo sostituisce. */
    const doPart = (owner: Provider, by = owner) =>
      speak(2, 'part', by, prompts.part(text, split, owner, owner === coordinator), {
        tolerant: true,
        split: { parts: partsOf(split, owner) },
        past: by === helper ? HELPER_HISTORY : undefined,
      });
    let [mine, theirs] = await both(doPart(coordinator), doPart(helper));
    if (!mine && !theirs) throw new CouncilError(lastError!);
    if (!mine || !theirs) {
      const [lost, able] = mine ? [helper, coordinator] : [coordinator, helper];
      emit({ type: 'notice', text: `${lastError!.message} La parte di ${PROVIDER_NAME[lost]} la fa ${PROVIDER_NAME[able]}.` });
      const rescued = await doPart(lost, able);
      if (!rescued) throw new CouncilError(lastError!);
      if (mine) theirs = rescued;
      else mine = rescued;
    }
    const { model, effort } = modelOf(config, coordinator);
    const step = { id: `s${++counter}`, phase: 3, role: 'synthesis', provider: coordinator, model, effort, startedAt: Date.now(), joined: true } as const;
    const truncated = mine!.truncated || theirs!.truncated;
    emit({ type: 'step_start', step: { ...step, status: 'running', text: '' } });
    emit({ type: 'step_done', id: step.id, patch: { text: `${mine!.text.trim()}\n\n${theirs!.text.trim()}`, truncated, ms: 0 } });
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

  /**
   * Prima una soluzione comune, decisa in due dai modelli leggeri. Poi metà lavoro a testa, nello stesso momento, e nessuno rifà la metà dell'altro.
   * Uno solo risponde solo se non c'è nulla da dividere.
   */
  async function divide(coordinator: Provider) {
    const helper = other(coordinator);
    const draft = await speak(1, 'split', coordinator, prompts.split(coordinator, helper, behind));
    if (!draft) {
      emit({ type: 'notice', text: `${lastError!.message} Questa risposta si basa solo su ${PROVIDER_NAME[helper]}.` });
      if (await speak(3, 'synthesis', helper, prompts.whole(), { tolerant: true })) return;
      throw new CouncilError(lastError!);
    }
    if (draft.split?.ready && draft.text && draft.text.length <= SHORT) return promote(draft.id);

    // Se il lavoro non era diviso si divide comunque, senza pagare un altro giro.
    const planned = isShared(draft.split ?? null);
    let split = planned ? draft.split! : evenSplit(coordinator, 'La risposta principale', 'I casi particolari e le alternative');
    let text = planned ? draft.text : '';
    if (!planned) emit({ type: 'step_done', id: draft.id, patch: { split } });

    const opinion = await speak(1, 'agree', helper, prompts.agree(text, split, helper, coordinator), { tolerant: true });
    if (opinion && !opinion.agrees) {
      text = [text, opinion.text].filter(Boolean).join('\n\n');
      split = opinion.split ?? split;
    }
    return together(coordinator, text, split);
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
    const writer = chooseWriter(config.writer, question, behind);
    emit({ type: 'writer', writer });
    await { split: divide, debate, devil }[config.mode](writer.provider);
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
