import { ONLY_FILES } from '@/lib/attachments';
import { BRAIN, estimateCost, HAND, modelOf, otherProvider as other, PROVIDER_NAME } from '@/lib/catalog';
import { isSimple } from '@/lib/task';
import { roughTokens } from '@/lib/tokens';
import type { AppError, Provider, Step, StepRole, Turn, TurnEvent, Usage } from '@/lib/types';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import { follow } from './follow';
import * as prompts from './prompts';
import type { Part } from './files';
import type { Caller, Exchange } from './providers';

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
 *   Fase 1  una risposta ciascuno, in parallelo (dibattito), una sola (avvocato del diavolo) o Claude che decide come procedere
 *   Fase 2  ognuno legge la risposta dell'altro (dibattito), oppure l'altro ne cerca i difetti (avvocato del diavolo)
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
    /** `since`: ciò che lo stesso modello ha già detto su questa domanda, come in una normale conversazione. */
    { since = [], tolerant }: { since?: Exchange[]; tolerant?: boolean } = {},
  ): Promise<{ text: string } | null> {
    const { model, effort } = modelOf(config, provider);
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
        history: [...history, ...since],
        ...(since.length ? { question: instruction, instruction: '' } : { question, parts, instruction }),
        signal: linked,
        onUsage: counted.set,
        onText: (text) => {
          if (!linked.aborted) emit({ type: 'delta', id, text });
        },
      });
      emit({
        type: 'step_done',
        id,
        patch: {
          text: res.text,
          ...priced(res.usage),
          truncated: res.truncated || undefined,
          servedBy: res.servedBy,
          ms: Date.now() - startedAt,
        },
      });
      return { text: res.text };
    } catch (e) {
      const error: AppError = linked.aborted
        ? { code: 'stopped', message: 'Intervento interrotto.' }
        : toAppError(e, provider);
      emit({ type: 'step_error', id, error, ms: Date.now() - startedAt, ...(counted.usage && priced(counted.usage)) });
      lastError = error;
      if (error.code === 'stopped' || (NEEDS_USER.has(error.code) && !tolerant)) throw new CouncilError(error);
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

  /** Una frase da dire a un modello, con ciò che ha già detto lui. */
  type Final = { instruction: string; since: Exchange[] };
  const said = (answer: string): Exchange => ({ question, answer, parts });

  /** Fase 3. Se chi deve scrivere non risponde, prova l'altro. */
  async function write(writer: Provider, mine: Final, others: Final) {
    if (await speak(3, 'synthesis', writer, mine.instruction, { since: mine.since, tolerant: true })) return;
    const backup = other(writer);
    emit({ type: 'notice', text: `${PROVIDER_NAME[writer]} non è riuscito a scrivere la risposta finale: la scrive ${PROVIDER_NAME[backup]}.` });
    if (!(await speak(3, 'synthesis', backup, others.instruction, { since: others.since, tolerant: true }))) throw new CouncilError(lastError!);
  }

  /** Ha risposto uno solo: la sua risposta è quella finale, senza chiedergliela di nuovo. */
  function alone(provider: Provider, text: string) {
    emit({ type: 'notice', text: `${lastError!.message} Questa risposta è solo di ${PROVIDER_NAME[provider]}.` });
    const { model, effort } = modelOf(config, provider);
    emit({ type: 'step_start', step: { id: `s${++counter}`, phase: 3, role: 'synthesis', provider, model, effort, status: 'done', text, startedAt: Date.now(), ms: 0 } });
  }

  async function debate(writer: Provider) {
    const [o, a] = await both(speak(1, 'analysis', 'openai', ''), speak(1, 'analysis', 'anthropic', ''));
    if (!o && !a) throw new CouncilError(lastError!);
    if (!o || !a) return alone(o ? 'openai' : 'anthropic', (o ?? a)!.text);

    const answers: Record<Provider, string> = { openai: o.text, anthropic: a.text };
    const asks = (p: Provider) => prompts.compare(other(p), answers[other(p)]);
    const [co, ca] = await both(
      speak(2, 'critique', 'openai', asks('openai'), { since: [said(o.text)] }),
      speak(2, 'critique', 'anthropic', asks('anthropic'), { since: [said(a.text)] }),
    );
    if (!co || !ca) emit({ type: 'notice', text: 'Il confronto è incompleto: almeno un commento non è arrivato.' });
    const opinions = { openai: co?.text, anthropic: ca?.text };
    const final = (p: Provider): Final => {
      const own = opinions[p];
      const theirs = opinions[other(p)];
      return {
        since: [said(answers[p]), ...(own ? [{ question: asks(p), answer: own }] : [])],
        instruction: theirs ? prompts.conclude(other(p), theirs) : prompts.merge(other(p), answers[other(p)]),
      };
    };
    await write(writer, final(writer), final(other(writer)));
  }

  /** Claude decide come procedere, ChatGPT fa il lavoro. Se uno dei due manca, prosegue l'altro. */
  async function guided() {
    let instruction = '';
    if (turn.guide ?? (!!parts?.length || !isSimple(turn.question))) {
      const note = await speak(1, 'split', BRAIN, prompts.handOver(), { tolerant: true });
      if (note?.text.trim()) instruction = prompts.received(note.text.trim());
      else emit({ type: 'notice', text: `${note ? '' : `${lastError!.message} `}${PROVIDER_NAME[HAND]} lavora senza le indicazioni di ${PROVIDER_NAME[BRAIN]}.` });
    }
    const reply = (p: Provider) => speak(3, 'synthesis', p, p === BRAIN ? '' : instruction, { tolerant: true });
    if (await reply(HAND)) return;
    emit({ type: 'notice', text: `${lastError!.message} Risponde ${PROVIDER_NAME[BRAIN]}.` });
    if (!(await reply(BRAIN))) throw new CouncilError(lastError!);
  }

  async function devil(author: Provider) {
    const critic = other(author);
    const first = await speak(1, 'analysis', author, '', { tolerant: true });
    if (!first) {
      const failed = lastError;
      const rescue = await speak(1, 'analysis', critic, '');
      if (!rescue) throw new CouncilError(lastError!);
      lastError = failed;
      return alone(critic, rescue.text);
    }
    const flaws = prompts.findFlaws(author, first.text);
    const review = await speak(2, 'review', critic, flaws, { tolerant: true });
    if (!review) return alone(author, first.text);
    await write(
      author,
      { since: [said(first.text)], instruction: prompts.conclude(critic, review.text) },
      { since: [{ question: `${question}\n\n${flaws}`, answer: review.text, parts }], instruction: 'Scrivi la risposta finale.' },
    );
  }

  const start = Date.now();
  try {
    // Le vecchie chat possono avere ancora la scelta automatica.
    const writer = config.writer === 'auto' ? HAND : config.writer;
    if (config.mode === 'direct') {
      if (!(await speak(3, 'synthesis', writer, ''))) throw new CouncilError(lastError!);
    } else await { split: guided, debate, devil }[config.mode](writer);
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
