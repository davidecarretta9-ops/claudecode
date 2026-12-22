import { ONLY_FILES } from '@/lib/attachments';
import { estimateCost, lightEffort, lightModel, modelOf, PROVIDER_NAME, quickModel } from '@/lib/catalog';
import { evenSplit, isShared, parseSplit, partsOf, withoutSplit, type Split } from '@/lib/split';
import { chooseWriter } from '@/lib/task';
import { parseVerdict } from '@/lib/turn';
import type { AppError, Provider, Step, StepRole, Turn, TurnEvent } from '@/lib/types';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import * as prompts from './prompts';
import type { Part } from './files';
import type { Caller, Exchange } from './providers';

/** Giri massimi dell'avvocato del diavolo: senza un limite due modelli testardi non smetterebbero mai. */
export const MAX_ROUNDS = 2;

/** Interventi brevi: lo sforzo scelto dall'utente serve a chi risolve e a chi scrive. */
const LIGHT = new Set<StepRole>(['split', 'agree', 'check', 'criteria']);
/** Chi valuta un testo già scritto vede solo la fine della conversazione. */
const JUDGES = new Set<StepRole>(['agree', 'check', 'criteria']);
const JUDGE_HISTORY = 1;
/** Dividere e approvare sono scelte semplici: basta il modello più leggero, se l'utente non ha chiesto uno sforzo alto. */
const QUICK = new Set<StepRole>(['split', 'agree']);
/** Chi aiuta ha già il piano, che riporta ciò che conta dei messaggi precedenti. */
const HELPER_HISTORY = 2;

/** Una risposta immediata più lunga di così era un lavoro da dividere. */
const SHORT = 400;

const other = (p: Provider): Provider => (p === 'openai' ? 'anthropic' : 'openai');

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
 *   Fase 1  analisi indipendente, in parallelo, oppure subito la risposta o un piano comune (lavoro diviso)
 *   Fase 2  confronto incrociato (dibattito), critica e correzione a giri (avvocato del diavolo)
 *           oppure ognuno la sua parte e, se serve, un controllo (lavoro diviso)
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
    opts: { round?: number; tolerant?: boolean; split?: Split; past?: number } = {},
  ): Promise<{ id: string; text: string; agrees?: boolean; split?: Split } | null> {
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
        role === 'review' || role === 'agree' || role === 'check'
          ? parseVerdict(res.text)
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
      return { id, ...verdict };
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
      replaced(writer, backup);
      if (await speak(3, 'synthesis', backup, instruction, { tolerant: true })) return;
    }
    throw new CouncilError(lastError!);
  }
  const replaced = (writer: Provider, backup: Provider) =>
    emit({
      type: 'notice',
      text: `${PROVIDER_NAME[writer]} non è riuscito a scrivere la risposta finale: la scrive ${PROVIDER_NAME[backup]}.`,
    });

  /** Percorso breve: chi aiuta fa la sua parte, chi coordina la controlla, aggiunge la propria e scrive la risposta. */
  async function relay(coordinator: Provider, text: string, split: Split) {
    const helper = other(coordinator);
    const theirs = await speak(2, 'part', helper, prompts.part(text, split, helper), {
      tolerant: true,
      split: { parts: partsOf(split, helper) },
      past: HELPER_HISTORY,
    });
    if (!theirs) {
      emit({ type: 'notice', text: `${lastError!.message} La parte di ${PROVIDER_NAME[helper]} la fa ${PROVIDER_NAME[coordinator]}.` });
    }
    const owners = theirs ? [coordinator] : [coordinator, helper];
    const finish = (by: Provider) =>
      speak(3, 'synthesis', by, prompts.finish(text, split, by, owners, theirs?.text), {
        tolerant: true,
        split: { parts: owners.flatMap((o) => partsOf(split, o)) },
      });
    if (await finish(coordinator)) return;
    if (theirs) {
      replaced(coordinator, helper);
      if (await finish(helper)) return;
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

  /**
   * Uno propone come dividersi il lavoro, poi ognuno fa la sua parte. Uno solo risponde solo se non c'è nulla da dividere.
   *   se sbagliare è difficile  percorso breve (`relay`): 3 interventi
   *   se costerebbe caro        l'altro approva il piano, parti nello stesso momento, controllo e unione: 6 interventi
   */
  async function divide(coordinator: Provider) {
    const helper = other(coordinator);
    const draft = await speak(1, 'split', coordinator, prompts.split(coordinator, helper));
    if (!draft) {
      const rescue = await speak(1, 'analysis', helper, prompts.analysis());
      if (!rescue) throw new CouncilError(lastError!);
      return alone(helper, rescue.text);
    }
    /** Chi coordina ha già risposto. Se la risposta è lunga vale come la sua parte. */
    const early = draft.split?.ready && draft.text ? draft : null;
    if (early && early.text.length <= SHORT) return promote(early.id);

    let text = early ? '' : draft.text;
    let split: Split;
    if (!early && isShared(draft.split ?? null)) {
      split = draft.split!;
      if (split.check !== false) {
        const opinion = await speak(1, 'agree', helper, prompts.agree(text, split, helper, coordinator), { tolerant: true });
        if (!opinion) emit({ type: 'notice', text: `${PROVIDER_NAME[helper]} non ha potuto dire la sua sul piano.` });
        else if (!opinion.agrees) {
          const final = await speak(1, 'split', coordinator, prompts.resplit(text, split, opinion.text, helper), { tolerant: true });
          if (final && isShared(final.split ?? null)) ({ text } = final), (split = final.split!);
        }
      }
    } else {
      // Il lavoro non era diviso: si divide comunque, senza pagare un altro giro.
      split = { ...evenSplit(coordinator, 'Risposta alla domanda', 'Verifiche, casi particolari e alternative'), check: false };
      emit({ type: 'step_done', id: draft.id, patch: early ? { role: 'part', phase: 2, split: { parts: partsOf(split, coordinator) } } : { split } });
    }
    if (!early && split.check === false && split.first !== coordinator) return relay(coordinator, text, split);

    /** `done` è la parte dell'altro, se è già pronta. `by` è diverso da `owner` quando lo sostituisce. */
    const doPart = (owner: Provider, done?: string, by = owner) =>
      speak(2, 'part', by, prompts.part(text, split, owner, done, by !== owner), {
        tolerant: true,
        split: { parts: partsOf(split, owner) },
      });
    const second = split.first && other(split.first);
    let mine: Awaited<ReturnType<typeof doPart>>;
    let theirs: typeof mine;
    if (early) [mine, theirs] = [early, await doPart(helper, early.text)];
    else if (second) {
      const a = await doPart(split.first!);
      const b = await doPart(second, a?.text);
      [mine, theirs] = second === helper ? [a, b] : [b, a];
    } else [mine, theirs] = await both(doPart(coordinator), doPart(helper));
    if (!mine && !theirs) throw new CouncilError(lastError!);
    if (!mine || !theirs) {
      const [failed, able] = mine ? [helper, coordinator] : [coordinator, helper];
      emit({ type: 'notice', text: `${lastError!.message} La parte di ${PROVIDER_NAME[failed]} la fa ${PROVIDER_NAME[able]}.` });
      const replaced = await doPart(failed, (mine ?? theirs)!.text, able);
      if (!replaced) throw new CouncilError(lastError!);
      if (mine) theirs = replaced;
      else mine = replaced;
    }

    // Chi scrive controlla la parte dell'altro mentre le unisce: resta da controllare la sua, se serve.
    const check = split.check === false ? null : await speak(2, 'check', helper, prompts.check(mine!.text, theirs!.text), { tolerant: true });
    if (!check && split.check !== false) emit({ type: 'notice', text: `${PROVIDER_NAME[helper]} non ha fatto il controllo.` });
    await write(coordinator, helper, [
      { tag: 'parte', text: mine!.text },
      { tag: 'parte', text: theirs!.text },
      ...(check ? [{ tag: 'critica' as const, text: check.text }] : []),
    ]);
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
    const writer = chooseWriter(config.writer, question);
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
