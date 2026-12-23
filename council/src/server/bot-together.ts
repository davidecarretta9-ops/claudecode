import { roughTokens, type Behind } from '@/lib/tokens';
import { parseReply, soloBot, type Bot, type BotStep, type EntryKind, type Source } from '@/lib/bots';
import { lightEffort, otherProvider, PROVIDER_NAME } from '@/lib/catalog';
import { isShared, parseOpinion, parseSplit, partsOf, withoutSplit } from '@/lib/split';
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
  /** Chi oggi ha lavorato meno, se c'è differenza. */
  behind?: Behind | null;
  bot: Bot;
  kind: EntryKind;
  /** Un controllo partito da solo: il piano lo fa uno solo. */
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

/** A chi approva il piano bastano gli ultimi messaggi. */
const AGREE_HISTORY = 4;

const SIMPLE = /<semplice\s*\/?>/i;
/** Senza chiave, credito o accesso al modello il bot si ferma e lo dice. Per il resto basta uno dei due. */
const isFatal = (e: AppError) => NEEDS_USER.has(e.code) && e.code !== 'too_long';

/**
 * ChatGPT e Claude insieme, per un bot.
 *
 *   1. uno decide chi fa cosa e l'altro approva. Se è una cosa sola la fa uno solo, e finisce lì
 *   2. ognuno fa la sua parte, nello stesso momento
 *   3. chi scrive le unisce, senza cercare ancora, in un messaggio solo
 *
 * Nessuno rifà o ricontrolla la parte dell'altro: ognuno cerca solo per la propria, e chi le unisce non cerca più.
 * Nei controlli automatici l'incarico è sempre lo stesso, quindi il piano lo fa uno solo. Se nessuno
 * trova novità ci si ferma dopo le due parti. I modelli sono sempre quelli scelti dall'utente.
 */
export async function answerTogether({ bot, kind, routine, behind, history, task, parts, signal, speak, onStage }: Deps): Promise<Outcome> {
  const writer = bot.provider;
  const partner = otherProvider(writer);
  const steps: BotStep[] = [];
  const notices: string[] = [];
  const check = kind === 'check';

  /** Metà lavoro, meno ricerche. */
  const half = (v: Voice): Voice => ({ ...v, searches: prompts.PART_SEARCHES });
  /** Quanto dell'ingresso di ogni risposta è servito a lavorare in due. */
  const talk = new WeakMap<object, number>();
  const log = (step: BotStep['kind'], provider: Provider, { model }: Voice, r: BotCallResult | AppError, more: Partial<BotStep> = {}) =>
    steps.push({ kind: step, provider, model, ...(usable(r) && { usage: r.usage, talk: talk.get(r) }), ...more });

  const attempt = async (stage: BotStep['kind'], provider: Provider, voice: Voice, messages: Messages): Promise<BotCallResult | AppError> => {
    try {
      const r = await speak(stage, provider, messages, signal, voice);
      talk.set(r, roughTokens(messages.at(-1)!.content.length - task.length));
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

  // ---------- 1. Chi fa cosa
  onStage('Si dividono il lavoro');
  /** Organizzare: stesso modello, meno sforzo e niente ricerche. */
  const quick = (p: Provider): Voice => {
    const { model, effort } = soloBot(bot, p);
    return { model, effort: lightEffort(effort), web: false };
  };
  // Organizza chi non scriverà la risposta: così ognuno dei due ha un passaggio in più.
  const planner = quick(partner);
  const planned = await attempt('split', partner, planner, ask(prompts.splitTask(task, partner, writer, check, behind)));
  if (!check && usable(planned) && !planned.truncated && SIMPLE.test(planned.text) && parseReply(planned.text).message)
    return { text: planned.text, truncated: false, sources: planned.sources, steps, notices, model: planner.model };
  const read = usable(planned) ? parseSplit(planned.text) : null;
  if (!read || !isShared(read)) {
    // Una cosa sola: la fa uno solo, come se il bot avesse un modello solo. Se non ce la fa passa all'altro.
    let author = read?.parts[0]?.provider ?? writer;
    if (!usable(planned)) notices.push(`${planned.message} Se ne occupa ${PROVIDER_NAME[author]}.`);
    onStage(`Se ne occupa ${PROVIDER_NAME[author]}`);
    let done = await attempt('final', author, soloBot(bot, author), ask(task));
    if (!usable(done) && !(isFatal(done) && author === writer)) {
      author = otherProvider(author);
      notices.push(`${done.message} La risposta l’ha scritta ${PROVIDER_NAME[author]}.`);
      done = await attempt('final', author, soloBot(bot, author), ask(task));
    }
    if (!usable(done)) throw new CouncilError(done);
    log('split', partner, planner, planned, usable(planned) ? { text: `Se ne occupa ${PROVIDER_NAME[read?.parts[0]?.provider ?? writer]}: è una cosa sola.` } : { failed: true });
    log('final', author, soloBot(bot, author), done);
    return { text: done.text, truncated: done.truncated, sources: done.sources, steps, notices, model: soloBot(bot, author).model };
  }
  let split = read;
  let idea = usable(planned) ? withoutSplit(planned.text).replace(/<[^>]*>/g, '').trim() : '';
  const share = (p: Provider) => partsOf(split, p);
  const titles = (p: Provider) => share(p).map((x) => x.title).join('; ');
  log('split', partner, planner, planned, {
    text: `${idea || 'Ci dividiamo il lavoro così.'}\n\n- Io: ${titles(partner)}\n- Tu: ${titles(writer)}`,
  });
  if (!routine) {
    const voice = quick(writer);
    const opinion = await attempt('agree', writer, voice, ask(prompts.agreeTask(task, idea, split.parts, PROVIDER_NAME[partner]), last(AGREE_HISTORY)));
    if (usable(opinion)) {
      const own = parseOpinion(opinion.text);
      if (!own.agrees) {
        idea = [idea, own.text].filter(Boolean).join('\n');
        split = own.split ?? split;
      }
      const changed = own.split ? `\n\n- Io: ${titles(writer)}\n- Tu: ${titles(partner)}` : '';
      log('agree', writer, voice, opinion, { text: (own.text || 'Va bene così.') + changed, agrees: own.agrees });
    }
  }
  const job = prompts.withIdea(task, idea);

  // ---------- 2. Ognuno la sua parte
  onStage('ChatGPT e Claude fanno ognuno la sua parte');
  const doPart = (p: Provider) =>
    attempt('part', p, half(soloBot(bot, p)), ask(prompts.partTask(job, share(p), share(otherProvider(p)), PROVIDER_NAME[otherProvider(p)], check)));
  const [own, theirs] = await Promise.all([doPart(writer), doPart(partner)]);
  if (!usable(own) && (isFatal(own) || !usable(theirs))) throw new CouncilError(!usable(theirs) && isFatal(theirs) && !isFatal(own) ? theirs : own);

  const empty = (r: BotCallResult | AppError) => (check && usable(r) ? prompts.NOTHING.exec(r.text)?.[1].trim() : undefined);
  const say = (r: BotCallResult | AppError) => (usable(r) ? empty(r) || r.text.replace(prompts.NOTHING, '$1').trim() : '');
  for (const [p, r] of [[writer, own], [partner, theirs]] as const) log('part', p, soloBot(bot, p), r, usable(r) ? { text: say(r) } : { failed: true });
  const found = [own, theirs].flatMap((r) => (usable(r) ? r.sources : []));
  const reasons = [empty(own), empty(theirs)];
  if (reasons.every((r) => r !== undefined)) {
    const why = [...new Set(reasons.filter(Boolean))].join(' ') || 'Nessuna novità.';
    return { text: `<nessuna_novita>${why}</nessuna_novita>`, truncated: false, sources: [], steps, notices };
  }

  // ---------- 3. Una risposta sola
  const failed = !usable(own) ? { who: writer, error: own } : !usable(theirs) ? { who: partner, error: theirs } : null;
  if (failed) notices.push(`${failed.error.message} La parte di ${PROVIDER_NAME[failed.who]} l’ha fatta ${PROVIDER_NAME[otherProvider(failed.who)]}.`);
  const join = (p: Provider) => {
    const q = otherProvider(p);
    const [mine, other] = p === writer ? [own, theirs] : [theirs, own];
    return ask(prompts.joinTask(job, say(mine), usable(other) ? say(other) : null, share(q), PROVIDER_NAME[q]));
  };
  /** Con le due parti già pronte basta metterle insieme, senza cercare. Se ne manca una, chi unisce fa anche quella. */
  const closer = (p: Provider): Voice => (failed ? half(soloBot(bot, p)) : { ...soloBot(bot, p), web: false });
  let author = failed?.who === writer ? partner : writer;
  onStage(`${PROVIDER_NAME[author]} unisce le due parti`);
  let final = await attempt('final', author, closer(author), join(author));
  if (!usable(final) && !failed && !isFatal(final)) {
    author = otherProvider(author);
    notices.push(`${final.message} La risposta l’ha scritta ${PROVIDER_NAME[author]}.`);
    final = await attempt('final', author, closer(author), join(author));
  }
  if (!usable(final)) throw new CouncilError(failed && isFatal(failed.error) && !isFatal(final) ? failed.error : final);
  log('final', author, closer(author), final);

  // Tra le fonti trovate dai due si mostrano quelle che la risposta usa davvero.
  const all = new Map([...final.sources, ...found].map((s) => [s.url, s]));
  const cited = new Set(final.sources.map((s) => s.url));
  const { text, truncated } = final;
  return { text, truncated, sources: [...all.values()].filter((s) => cited.has(s.url) || text.includes(s.url)), steps, notices };
}
