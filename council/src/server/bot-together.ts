import { parseReply, soloBot, type Bot, type BotStep, type EntryKind, type Source } from '@/lib/bots';
import { lightEffort, lightModel, otherProvider, PROVIDER_NAME, quickModel } from '@/lib/catalog';
import { evenSplit, isShared, parseOpinion, parseSplit, partsOf, withoutSplit } from '@/lib/split';
import type { AppError, Effort, Provider } from '@/lib/types';
import * as prompts from './bot-prompts';
import type { BotCall, BotCallResult } from './bot-providers';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import type { Part } from './files';

/** Quale modello parla, e se può cercare sul web. */
export interface Voice {
  model: string;
  effort: Effort;
  web?: false;
  /** Quante ricerche può fare, se meno del solito. */
  searches?: number;
}
type Messages = BotCall['messages'];

interface Deps {
  bot: Bot;
  kind: EntryKind;
  /** Un controllo partito da solo: le ricerche le fanno i modelli più leggeri. */
  routine: boolean;
  history: Messages;
  /** Allegati del messaggio a cui si risponde. */
  parts?: Part[];
  task: string;
  signal: AbortSignal;
  /** Fa parlare uno dei due e ne conta la spesa. */
  speak: (stage: BotStep['kind'], provider: Provider, messages: Messages, signal: AbortSignal, voice: Voice) => Promise<BotCallResult>;
  /** Cosa sta succedendo, da mostrare all'utente. */
  onStage: (doing: string) => void;
}

interface Outcome {
  text: string;
  truncated: boolean;
  sources: Source[];
  steps: BotStep[];
  notices: string[];
  /** Se ha risposto un modello diverso da quello scelto. */
  model?: string;
}

/** Per organizzare basta il modello equilibrato, se quello leggero non si può usare. */
function plannerOf(bot: Bot, provider: Provider) {
  const { model, effort } = soloBot(bot, provider);
  return { model: lightModel(provider, model), effort: lightEffort(effort) };
}
/** A chi approva il piano bastano gli ultimi messaggi. */
const AGREE_HISTORY = 2;
/** Nei controlli automatici ciò che conta sta negli appunti: solo chi scrive il messaggio rivede tutta la chat. */
const ROUTINE_HISTORY = 6;

const SIMPLE = /<semplice\s*\/?>/i;
/** Senza chiave, credito o accesso al modello il bot si ferma e lo dice. Per il resto basta uno dei due. */
const isFatal = (e: AppError) => NEEDS_USER.has(e.code) && e.code !== 'too_long';

/**
 * ChatGPT e Claude insieme, per un bot.
 *
 *   1. i due modelli leggeri trovano una soluzione comune, o uno risponde se non c'è nulla da dividere
 *   2. chi aiuta fa la sua parte
 *   3. chi scrive parte da lì, fa la propria e risponde
 *
 * Nessuno rifà o ricontrolla la parte dell'altro: ognuno cerca solo per la propria, e chi unisce due parti già pronte non cerca più.
 * Nei controlli automatici l'incarico è sempre lo stesso, quindi il piano lo fa uno solo. Le due parti le fanno i modelli
 * leggeri, nello stesso momento: se nessuno trova novità ci si ferma lì.
 */
export async function answerTogether({ bot, kind, routine, history, task, parts, signal, speak, onStage }: Deps): Promise<Outcome> {
  const writer = bot.provider;
  const partner = otherProvider(writer);
  const steps: BotStep[] = [];
  const notices: string[] = [];
  const check = kind === 'check';

  const lightest = (p: Provider): Voice | null => {
    const { model, effort } = soloBot(bot, p);
    const quick = quickModel(p, model, effort);
    return quick ? { model: quick, effort: 'low' } : null;
  };
  const worker = (p: Provider): Voice => (routine && lightest(p)) || soloBot(bot, p);
  /** Metà lavoro, meno ricerche. */
  const half = (v: Voice): Voice => ({ ...v, searches: prompts.PART_SEARCHES });
  const log = (step: BotStep['kind'], provider: Provider, { model }: Voice, more: Partial<BotStep> = {}) =>
    steps.push({ kind: step, provider, model, ...more });

  const attempt = async (stage: BotStep['kind'], provider: Provider, voice: Voice, messages: Messages): Promise<BotCallResult | AppError> => {
    try {
      const r = await speak(stage, provider, messages, signal, voice);
      return r.text.trim() ? r : { code: 'internal', provider, message: `${PROVIDER_NAME[provider]} non ha scritto nulla.` };
    } catch (e) {
      if (signal.aborted) throw new CouncilError({ code: 'stopped', message: 'Interrotto.' });
      return toAppError(e, provider);
    }
  };
  const usable = (r: BotCallResult | AppError): r is BotCallResult => 'usage' in r;
  const last = (n: number) => {
    const some = history.slice(-n);
    while (some[0]?.role === 'assistant') some.shift();
    return some;
  };
  const ask = (content: string, past = history): Messages => [...past, { role: 'user', content, parts }];
  const enough = routine ? last(ROUTINE_HISTORY) : history;

  // ---------- 1. Chi fa cosa
  onStage('Si dividono il lavoro');
  const quick = (p: Provider): Voice => ({ ...(lightest(p) ?? plannerOf(bot, p)), web: false });
  const planner = quick(writer);
  const planned = await attempt('split', writer, planner, ask(prompts.splitTask(task, PROVIDER_NAME[writer], PROVIDER_NAME[partner], check), enough));
  if (!check && usable(planned) && !planned.truncated && SIMPLE.test(planned.text) && parseReply(planned.text).message)
    return { text: planned.text, truncated: false, sources: planned.sources, steps, notices, model: planner.model };
  // Se il piano non riesce o affida tutto a uno solo si divide comunque, senza un altro giro.
  const read = usable(planned) ? parseSplit(planned.text) : null;
  let split = isShared(read)
    ? read
    : evenSplit(writer, 'Le informazioni principali', 'Le novità più recenti, le eccezioni e i casi particolari');
  let idea = isShared(read) && usable(planned) ? withoutSplit(planned.text).replace(/<[^>]*>/g, '').trim() : '';
  const share = (p: Provider) => partsOf(split, p);
  const titles = (p: Provider) => share(p).map((x) => x.title).join('; ');
  log('split', writer, planner, {
    text: `${idea || 'Ci dividiamo il lavoro così.'}\n\n- Io: ${titles(writer)}\n- Tu: ${titles(partner)}`,
  });
  if (!routine) {
    const voice = quick(partner);
    const opinion = await attempt('agree', partner, voice, ask(prompts.agreeTask(task, idea, split.parts, PROVIDER_NAME[writer]), last(AGREE_HISTORY)));
    if (usable(opinion)) {
      const own = parseOpinion(opinion.text);
      if (!own.agrees) {
        idea = [idea, own.text].filter(Boolean).join('\n');
        split = own.split ?? split;
      }
      const changed = own.split ? `\n\n- Io: ${titles(partner)}\n- Tu: ${titles(writer)}` : '';
      log('agree', partner, voice, { text: (own.text || 'Va bene così.') + changed, agrees: own.agrees });
    }
  }
  const job = prompts.withIdea(task, idea);

  // ---------- 2. Ognuno la sua parte
  onStage(routine ? 'ChatGPT e Claude fanno ognuno la sua parte' : `${PROVIDER_NAME[partner]} fa la sua parte`);
  const doPart = (p: Provider) =>
    attempt('part', p, half(worker(p)), ask(prompts.partTask(job, share(p), share(otherProvider(p)), PROVIDER_NAME[otherProvider(p)], check), enough));
  // Fuori dai controlli automatici chi scrive farà la sua parte insieme alla risposta: un intervento in meno.
  const [own, theirs] = await Promise.all([routine ? doPart(writer) : null, doPart(partner)]);
  if (own && !usable(own) && (isFatal(own) || !usable(theirs))) throw new CouncilError(!usable(theirs) && isFatal(theirs) && !isFatal(own) ? theirs : own);

  const empty = (r: BotCallResult | AppError | null) => (check && r && usable(r) ? prompts.NOTHING.exec(r.text)?.[1].trim() : undefined);
  const say = (r: BotCallResult | AppError) => (usable(r) ? empty(r) || r.text.replace(prompts.NOTHING, '$1').trim() : '');
  for (const [p, r] of [[writer, own], [partner, theirs]] as const) if (r) log('part', p, worker(p), usable(r) ? { text: say(r) } : { failed: true });
  const found = [own, theirs].flatMap((r) => (r && usable(r) ? r.sources : []));
  const reasons = [empty(own), empty(theirs)];
  if (reasons.every((r) => r !== undefined)) {
    const why = [...new Set(reasons.filter(Boolean))].join(' ') || 'Nessuna novità.';
    return { text: `<nessuna_novita>${why}</nessuna_novita>`, truncated: false, sources: [], steps, notices };
  }

  // ---------- 3. Una risposta sola
  const failed = own && !usable(own) ? { who: writer, error: own } : !usable(theirs) ? { who: partner, error: theirs } : null;
  if (failed) notices.push(`${failed.error.message} La parte di ${PROVIDER_NAME[failed.who]} l’ha fatta ${PROVIDER_NAME[otherProvider(failed.who)]}.`);
  const join = (p: Provider) => {
    const q = otherProvider(p);
    if (!own) {
      const todo = usable(theirs) ? share(writer) : [...share(writer), ...share(partner)];
      return ask(prompts.finishTask(job, todo, usable(theirs) ? say(theirs) : null, PROVIDER_NAME[q]));
    }
    const [mine, other] = p === writer ? [own, theirs] : [theirs, own];
    return ask(prompts.joinTask(job, say(mine), usable(other) ? say(other) : null, share(q), PROVIDER_NAME[q]));
  };
  /** Con le due parti già pronte non serve cercare ancora. Se uno solo fa tutto ha le ricerche di sempre. */
  const closer = (p: Provider): Voice => {
    const voice = soloBot(bot, p);
    if (failed) return own ? half(voice) : voice;
    return own ? { ...voice, web: false } : half(voice);
  };
  let author = failed?.who === writer ? partner : writer;
  onStage(own ? `${PROVIDER_NAME[author]} unisce le due parti` : `${PROVIDER_NAME[author]} fa la sua parte e risponde`);
  let final = await attempt('final', author, closer(author), join(author));
  if (!usable(final) && !failed && !isFatal(final)) {
    author = otherProvider(author);
    notices.push(`${final.message} La risposta l’ha scritta ${PROVIDER_NAME[author]}.`);
    final = await attempt('final', author, closer(author), join(author));
  }
  if (!usable(final)) throw new CouncilError(failed && isFatal(failed.error) && !isFatal(final) ? failed.error : final);
  log('final', author, soloBot(bot, author), own ? {} : { text: titles(writer) });

  // Tra le fonti trovate dai due si mostrano quelle che la risposta usa davvero.
  const all = new Map([...final.sources, ...found].map((s) => [s.url, s]));
  const cited = new Set(final.sources.map((s) => s.url));
  const { text, truncated } = final;
  return { text, truncated, sources: [...all.values()].filter((s) => cited.has(s.url) || text.includes(s.url)), steps, notices };
}
