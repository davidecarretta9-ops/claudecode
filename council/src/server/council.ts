import { ONLY_FILES } from '@/lib/attachments';
import { estimateCost, lightEffort, lightModel, modelOf, PROVIDER_NAME, quickModel } from '@/lib/catalog';
import { isShared, parseSplit, partsOf, withoutSplit, type Split } from '@/lib/split';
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
const LIGHT = new Set<StepRole>(['quick', 'agree', 'check', 'criteria']);
/** Chi valuta un testo già scritto usa il modello equilibrato e vede solo la fine della conversazione. */
const JUDGES = new Set<StepRole>(['agree', 'check', 'criteria']);
const JUDGE_HISTORY = 1;

/** Una domanda così lunga non è quasi mai facile: inutile provare. */
const MAX_QUICK = 4_000;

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
 *           oppure ognuno la sua parte e un controllo (lavoro diviso)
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
    opts: { round?: number; tolerant?: boolean; split?: Split } = {},
  ): Promise<{ id: string; text: string; agrees?: boolean; split?: Split } | null> {
    const { model: picked, effort: chosen } = modelOf(config, provider);
    const judges = JUDGES.has(role);
    const model = role === 'quick' ? (quickModel(provider, picked, chosen) ?? picked) : judges ? lightModel(provider, picked) : picked;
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
        history: judges ? history.slice(-JUDGE_HISTORY) : history,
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

  /** Di norma chi coordina risponde subito e l'altro controlla, se serve. Per un lavoro grande: piano comune, poi ognuno fa la sua parte. */
  async function divide(coordinator: Provider) {
    const helper = other(coordinator);
    const { model, effort } = modelOf(config, coordinator);
    if (!turn.demo && quickModel(coordinator, model, effort) && question.length <= MAX_QUICK) {
      const quick = await speak(1, 'quick', coordinator, prompts.quick(), { tolerant: true });
      if (quick?.text.trim() && !prompts.PASS.test(quick.text)) return promote(quick.id);
      if (quick) emit({ type: 'step_done', id: quick.id, patch: { text: 'Per questa serve un modello più capace: passo la domanda.' } });
    }
    const draft = await speak(1, 'split', coordinator, prompts.split(coordinator, helper));
    if (!draft) {
      const rescue = await speak(1, 'analysis', helper, prompts.analysis());
      if (!rescue) throw new CouncilError(lastError!);
      return alone(helper, rescue.text);
    }
    if (draft.split?.ready && draft.text) {
      if (draft.split.check === false) return promote(draft.id);
      emit({ type: 'step_done', id: draft.id, patch: { role: 'part', phase: 2, split: undefined } });
      return finish(coordinator, [{ tag: 'proposta', text: draft.text }], prompts.check(draft.text), draft.id);
    }
    let plan = draft.split && { text: draft.text, split: draft.split };
    if (isShared(plan?.split ?? null)) {
      const opinion = await speak(1, 'agree', helper, prompts.agree(plan!.text, plan!.split, helper, coordinator), { tolerant: true });
      if (!opinion) emit({ type: 'notice', text: `${PROVIDER_NAME[helper]} non ha potuto dire la sua sul piano.` });
      else if (!opinion.agrees) {
        const final = await speak(1, 'split', coordinator, prompts.resplit(plan!.text, plan!.split, opinion.text, helper), { tolerant: true });
        if (final?.split) plan = { text: final.text, split: final.split };
      }
    }

    // Il piano affida tutto a uno solo, o non si è capito: uno risolve, l'altro controlla.
    if (!plan || !isShared(plan.split)) {
      const chosen = plan?.split.parts[0]?.provider ?? coordinator;
      let solver = chosen;
      let solved = await speak(2, 'part', solver, prompts.whole(), { tolerant: true });
      if (!solved) {
        solver = other(chosen);
        solved = await speak(2, 'part', solver, prompts.whole());
        if (!solved) throw new CouncilError(lastError!);
        emit({ type: 'notice', text: `${PROVIDER_NAME[chosen]} non ha risposto: ha risolto la domanda ${PROVIDER_NAME[solver]}.` });
      }
      if (solver !== coordinator) emit({ type: 'writer', writer: { provider: solver, reason: 'ha risolto la domanda' } });
      return finish(solver, [{ tag: 'proposta', text: solved.text }], prompts.check(solved.text), solved.id);
    }

    const { text, split } = plan;
    /** `done` è la parte dell'altro, se è già pronta. `by` è diverso da `owner` quando lo sostituisce. */
    const doPart = (owner: Provider, done?: string, by = owner) =>
      speak(2, 'part', by, prompts.part(text, split, owner, done, by !== owner), {
        tolerant: true,
        split: { parts: partsOf(split, owner) },
      });
    const second = split.first && other(split.first);
    let mine: Awaited<ReturnType<typeof doPart>>;
    let theirs: typeof mine;
    if (second) {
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
    // Chi scrive controlla la parte dell'altro mentre le unisce: resta da controllare la sua.
    return finish(
      coordinator,
      [
        { tag: 'parte', text: mine!.text },
        { tag: 'parte', text: theirs!.text },
      ],
      prompts.check(mine!.text, theirs!.text),
    );

    /** `ready`: la risposta di uno solo, che va bene così se il controllo non trova nulla. */
    async function finish(author: Provider, material: prompts.Material[], instruction: string, ready?: string) {
      const check = await speak(2, 'check', other(author), instruction, { tolerant: true });
      if (!check) emit({ type: 'notice', text: `${PROVIDER_NAME[other(author)]} non ha fatto il controllo.` });
      if (ready && (!check || check.agrees)) return promote(ready);
      await write(author, other(author), [...material, ...(check ? [{ tag: 'critica' as const, text: check.text }] : [])]);
    }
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
