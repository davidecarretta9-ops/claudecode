import { AGENT_NAME, clip, countLines, soloConfig, type CodeConfig, type CodeItem, type CodeStep } from '@/lib/code';
import { lightEffort, lightModel, otherProvider } from '@/lib/catalog';
import { covers, evenSplit, filesOf, isShared, parseSplit, partsOf, turnOrder, withoutSplit, type Split } from '@/lib/split';
import { parseVerdict } from '@/lib/turn';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import type { Brief } from './code-brief';
import * as prompts from './code-prompts';
import { addUsage } from '@/lib/tokens';
import { inside, recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';

/** La parte di chi aiuta a rispondere, se non è stata decisa. */
const QUESTION = 'Cosa serve per rispondere bene, e dove è facile sbagliare';
/** Una modifica entro questo numero di righe può restare senza controllo, se chi l'ha organizzata pensa che non serva. */
const TINY = 150;
/** Righe di modifiche date a chi controlla, in caratteri: il resto lo trova nei file. */
const SHOWN = 12_000;

interface Deps {
  config: CodeConfig;
  brief: Pick<Brief, 'prompt' | 'by' | 'split'>;
  signal: AbortSignal;
  /** Avvia l'agente giusto, con la sua chiave e la sua memoria. */
  run: (provider: Provider, call: StageCall) => ReturnType<Agent>;
  emit: StageCall['emit'];
  ask: StageCall['ask'];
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
 * Claude Agent e Codex insieme. Chi ha preparato il prompt ha già proposto come dividersi:
 *
 *   a turno       la scelta normale: il secondo parte dal lavoro del primo, fa la sua parte e unisce tutto
 *   insieme       se il lavoro è grande e i file sono diversi: l'altro approva la divisione, ognuno fa la sua
 *                 parte nello stesso momento e chi coordina le unisce
 *   controllo     alla fine, tranne se un errore si vedrebbe subito e le righe sono poche
 *   una domanda   uno dà il suo parere, l'altro risponde
 */
export async function workTogether({ config, brief, signal, run, emit, ask, changes }: Deps): Promise<void> {
  const writer = config.provider;
  const partner = otherProvider(writer);
  const readOnly = config.access === 'read';
  const inner = new AbortController();
  const linked = AbortSignal.any([signal, inner.signal]);
  let usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let cost = 0;
  let counter = 0;
  let lastError: AppError | undefined;

  const WRITES = new Set<CodeStep['kind']>(['work', 'join', 'fix']);

  /** Chi ha già la richiesta nella sua memoria. Nel cloud ogni intervento riparte da zero. */
  const knows = new Set<Provider>(brief.by && [brief.by]);
  const requestFor = (p: Provider) => (knows.has(p) && !config.cloud ? prompts.KNOWN : brief.prompt);

  /** Un intervento. Restituisce null se l'agente non ce l'ha fatta ma si può proseguire. */
  async function act(
    kind: CodeStep['kind'],
    provider: Provider,
    instruction: string,
    { tolerant = false, avoid, part }: { tolerant?: boolean; avoid?: string[]; part?: Split } = {},
  ): Promise<Outcome | null> {
    const id = `p${++counter}`;
    const chosen = soloConfig(config, provider);
    // Lo sforzo scelto serve a chi scrive il codice e la risposta: organizzare e controllare costano meno.
    const light = WRITES.has(kind) || kind === 'answer' ? chosen : { ...chosen, effort: lightEffort(chosen.effort, kind === 'review' ? 'medium' : 'low') };
    // Chi controlla senza aver lavorato riceve già tutto: rileggere i suoi lavori precedenti sarebbe uno spreco.
    // Chi prepara i prompt invece deve ricordare com'è andata.
    const fresh = kind === 'review' && provider === partner && !knows.has(provider) && !config.cloud;
    const solo = fresh ? { ...light, model: lightModel(provider, light.model) } : light;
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
      return { text, items: record.items(), agrees, split };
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

  /** Se tutto è finito a uno solo, o non si è capito, si divide comunque: prima la modifica, poi chi la completa e la prova. */
  const inTwo = (s?: Split): Split => {
    if (isShared(s ?? null)) return s!;
    const first = s?.parts[0]?.provider ?? writer;
    const even = evenSplit(first, s?.parts.map((p) => p.title).join('; ') || 'Fare la modifica', 'Completare i casi particolari e provare il risultato');
    return { ...even, first, ...(s?.check === false && { check: false as const }) };
  };
  const question = brief.split?.parts.length === 0;
  let split = question ? undefined : inTwo(brief.split);
  /** Cosa è cambiato rispetto al prompt preparato, dopo le osservazioni dell'altro. */
  let changed = '';
  // A turno il secondo vede il lavoro del primo e può rimediare: approvare il piano serve solo se lavorano insieme.
  if (split && isShared(brief.split ?? null) && split.check !== false && !turnOrder(split, writer)) {
    const proposer = brief.by!;
    const judge = otherProvider(proposer);
    const opinion = await act('agree', judge, prompts.agree(requestFor(judge), split!, proposer), { tolerant: true });
    if (!opinion) emit({ type: 'notice', text: `${lastError!.message} ${AGENT_NAME[judge]} non ha potuto dire la sua sul piano.` });
    else if (!opinion.agrees) {
      const final = await act('split', proposer, prompts.resplit(opinion.text, judge), { tolerant: true });
      if (final?.split?.parts.length) ({ split, text: changed } = { split: inTwo(final.split), text: final.text });
    }
  }
  const before = await changes();
  /** Chi porta a termine il lavoro: l'altro lo controlla. */
  let lead = writer;
  let items: CodeItem[];
  let summary: string;

  /** Una domanda, oppure l'altro non ha il permesso di modificare i file. */
  async function alone(): Promise<Outcome> {
    const opinion =
      question && brief.split?.check !== false ? await act('plan', partner, prompts.opinion(requestFor(partner), [QUESTION], writer), { tolerant: true }) : null;
    const done = await act('work', writer, prompts.work([requestFor(writer), changed].filter(Boolean).join('\n\n'), opinion?.text));
    if (!done) throw new CouncilError(lastError!);
    return done;
  }

  /** Ognuno fa la sua parte, poi chi coordina le unisce. */
  async function divided(split: Split): Promise<Outcome> {
    const first = turnOrder(split, writer);
    const doPart = (p: Provider, turn: 'together' | 'first' | 'second', summary?: string, closes = false) => {
      const q = otherProvider(p);
      const mine = filesOf(split, p);
      // Se lavorano a turno un file può passare di mano.
      const avoid = turn === 'together' ? filesOf(split, q).filter((f) => !covers(mine, f)) : [];
      return act(closes ? 'join' : 'work', p, prompts.part(requestFor(p), changed, split, p, q, { turn, summary, closes }), { tolerant: true, avoid, part: split });
    };
    const done: Partial<Record<Provider, Outcome | null>> = {};
    if (first) {
      const second = otherProvider(first);
      done[first] = await doPart(first, 'first');
      // Chi viene dopo ha già davanti tutto il lavoro: lo unisce lui.
      const closes = !!done[first];
      const last = (done[second] = await doPart(second, 'second', done[first]?.text, closes));
      if (closes && last) {
        lead = second;
        return { ...last, items: [...done[first]!.items, ...last.items] };
      }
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
    const files = editedFiles(done[helper]?.items ?? []);
    const strays = first ? [] : files.filter((f) => covers(filesOf(split, lead), f));
    const joined = await act(
      'join',
      lead,
      prompts.join(requestFor(lead), helper, { summary: done[helper]?.text, missing, strays, files }),
    );
    if (!joined) throw new CouncilError(lastError!);
    return { ...joined, items: [...made, ...joined.items] };
  }

  if (split) {
    if (await mayWrite(partner, describeParts(split, partner))) ({ items, text: summary } = await divided(split));
    else {
      emit({ type: 'notice', text: `${AGENT_NAME[partner]} non ha il permesso di modificare i file: fa tutto ${AGENT_NAME[writer]}.` });
      ({ items, text: summary } = await alone());
    }
  } else ({ items, text: summary } = await alone());
  const reviewer = otherProvider(lead);

  const now = await changes();
  const edited = items.some((i) => i.kind === 'edit' && i.status === 'done');
  // Senza Git non si può sapere se un comando ha cambiato dei file: nel dubbio si controlla.
  const touched = edited || now !== before || (now === null && items.some((i) => i.kind === 'command'));
  if (!touched) return; // era una domanda: non c'è nulla da controllare

  const lines = size(items, before === '' ? now : null);
  if (split?.check === false && lines !== null && lines <= TINY) {
    emit({ type: 'notice', text: 'È una modifica piccola: per risparmiare non c’è stato un controllo finale.' });
    return;
  }

  const review = await act(
    'review',
    reviewer,
    prompts.review(requestFor(reviewer), lead, { summary, changes: describe(items, now, !!before) }),
    { tolerant: true },
  );
  if (!review) {
    emit({ type: 'notice', text: `${lastError!.message} Il lavoro è fatto, ma ${AGENT_NAME[reviewer]} non l’ha controllato.` });
    return;
  }
  // Una correzione sola, provata da chi la fa: un altro giro di controlli costerebbe quasi quanto il lavoro.
  if (!review.agrees && !(await act('fix', lead, prompts.fix(review.text, reviewer), { tolerant: true }))) {
    emit({ type: 'notice', text: `${lastError!.message} Restano i problemi indicati nel controllo di ${AGENT_NAME[reviewer]}.` });
  }
}

const changesIn = (items: CodeItem[]) => items.flatMap((i) => (i.kind === 'edit' && i.status === 'done' ? i.files : []));
const editedFiles = (items: CodeItem[]) => [...new Set(changesIn(items).map((f) => f.path))];

/** Quante righe sono cambiate, oppure null se non si sa. */
function size(items: CodeItem[], git: string | null): number | null {
  const files = changesIn(items);
  // Le righe di intestazione di Git (+++ e ---) non sono modifiche.
  const diff = git ? git.replace(/^(\+\+\+|---) .*$/gm, '') : files.every((f) => f.diff) ? files.map((f) => f.diff).join('\n') : null;
  if (!diff) return null;
  const { added, removed } = countLines(diff);
  return added + removed;
}

/** Cosa è cambiato, per chi controlla: con Git le righe esatte, altrimenti ciò che si sa dei file toccati. */
function describe(items: CodeItem[], git: string | null, dirty: boolean): string {
  const files = changesIn(items);
  const names = editedFiles(items);
  const list = names.length ? `File modificati: ${names.join(', ')}` : 'File modificati: non indicati.';
  if (git) {
    const note = dirty ? '\nQui sotto ci sono anche modifiche che esistevano già prima di questo lavoro.' : '';
    return `${list}${note}\n\n${clip(git, SHOWN)}`;
  }
  const diffs = files.filter((f) => f.diff).map((f) => `${f.path}\n${f.diff}`);
  return `${list}${diffs.length ? `\n\n${clip(diffs.join('\n\n'), SHOWN)}` : ''}`;
}
