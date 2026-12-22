import { parseReply, soloBot, type Bot, type BotStep, type EntryKind, type Source } from '@/lib/bots';
import { lightEffort, lightModel, otherProvider, PROVIDER_NAME } from '@/lib/catalog';
import { parseVerdict } from '@/lib/turn';
import type { AppError, Provider } from '@/lib/types';
import * as prompts from './bot-prompts';
import type { BotCall, BotCallResult } from './bot-providers';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import type { Part } from './files';

type Messages = BotCall['messages'];

interface Deps {
  bot: Bot;
  kind: EntryKind;
  history: Messages;
  /** Allegati del messaggio a cui si risponde. */
  parts?: Part[];
  task: string;
  signal: AbortSignal;
  /** Fa parlare uno dei due e ne conta la spesa. */
  speak: (stage: BotStep['kind'], provider: Provider, messages: Messages, signal: AbortSignal) => Promise<BotCallResult>;
  /** Cosa sta succedendo, da mostrare all'utente. */
  onStage: (doing: string) => void;
}

interface Outcome {
  text: string;
  truncated: boolean;
  sources: Source[];
  steps: BotStep[];
  notices: string[];
}

/** Chi controlla ha già la risposta davanti: bastano il modello equilibrato e gli ultimi messaggi. */
export function reviewerOf(bot: Bot, provider: Provider) {
  const { model, effort } = soloBot(bot, provider);
  return { model: lightModel(provider, model), effort: lightEffort(effort) };
}
const REVIEW_HISTORY = 6;

const SIMPLE = /<semplice\s*\/?>/i;
/** Senza chiave, credito o accesso al modello il bot si ferma e lo dice. Per il resto basta uno dei due. */
const isFatal = (e: AppError) => NEEDS_USER.has(e.code) && e.code !== 'too_long';

/**
 * ChatGPT e Claude insieme, per un bot.
 *
 *   1. uno prepara la risposta
 *   2. l'altro la controlla e, se serve, il primo la corregge una volta
 *
 * I bot lavorano spesso, quindi ci si ferma al primo passo quando basta: messaggi semplici
 * e controlli senza novità.
 */
export async function answerTogether({ bot, kind, history, task, parts, signal, speak, onStage }: Deps): Promise<Outcome> {
  const writer = bot.provider;
  const partner = otherProvider(writer);
  const steps: BotStep[] = [];
  const notices: string[] = [];
  const log = (step: BotStep['kind'], provider: Provider, more: Partial<BotStep> = {}) =>
    steps.push({ kind: step, provider, model: (step === 'review' ? reviewerOf : soloBot)(bot, provider).model, ...more });

  const halt = () => {
    if (signal.aborted) throw new CouncilError({ code: 'stopped', message: 'Interrotto.' });
  };
  const attempt = async (stage: BotStep['kind'], provider: Provider, messages: Messages): Promise<BotCallResult | AppError> => {
    try {
      const r = await speak(stage, provider, messages, signal);
      return r.text.trim() ? r : { code: 'internal', provider, message: `${PROVIDER_NAME[provider]} non ha scritto nulla.` };
    } catch (e) {
      halt();
      return toAppError(e, provider);
    }
  };
  const usable = (r: BotCallResult | AppError): r is BotCallResult => 'usage' in r;
  const draftFor = (p: Provider): Messages => [...history, { role: 'user', content: prompts.draftTask(task, PROVIDER_NAME[otherProvider(p)]), parts }];
  /** Si ferma qui, con la risposta già pronta. */
  const settle = (r: BotCallResult): Outcome => ({ text: r.text, truncated: r.truncated, sources: r.sources, steps, notices });

  const own = await attempt('draft', writer, draftFor(writer));
  if (!usable(own)) {
    if (isFatal(own)) throw new CouncilError(own);
    const rescue = await attempt('draft', partner, draftFor(partner));
    if (!usable(rescue)) throw new CouncilError(isFatal(rescue) ? rescue : own);
    notices.push(`${own.message} Questa risposta è solo di ${PROVIDER_NAME[partner]}.`);
    return settle(rescue);
  }
  const read = parseReply(own.text);
  if (SIMPLE.test(own.text) || (kind === 'check' && !read.message)) return settle(own);

  onStage(`${PROVIDER_NAME[partner]} controlla la risposta`);
  const latest = history.slice(-REVIEW_HISTORY);
  while (latest[0]?.role === 'assistant') latest.shift();
  const checked = await attempt('review', partner, [
    ...latest,
    { role: 'user', content: prompts.reviewTask(task, own.text, own.sources, PROVIDER_NAME[writer]), parts },
  ]);
  if (!usable(checked)) {
    notices.push(`${checked.message} ${PROVIDER_NAME[partner]} non ha potuto controllare questa risposta.`);
    return settle(own);
  }
  const verdict = parseVerdict(checked.text);
  if (verdict.agrees) {
    log('draft', writer);
    log('review', partner, verdict);
    return settle(own);
  }
  log('draft', writer, { text: read.message || read.quiet || '' });
  log('review', partner, verdict);

  onStage(`${PROVIDER_NAME[writer]} rivede la risposta`);
  const fixed = await attempt('fix', writer, [
    ...draftFor(writer),
    { role: 'assistant', content: own.text },
    { role: 'user', content: prompts.fixTask(verdict.text, checked.sources, PROVIDER_NAME[partner]) },
  ]);
  log('fix', writer, usable(fixed) ? {} : { failed: true });
  if (!usable(fixed)) {
    notices.push(`${PROVIDER_NAME[partner]} aveva delle osservazioni, ma la correzione non è riuscita.`);
    return settle(own);
  }

  // Tra le fonti trovate dai due si mostrano quelle che la risposta finale usa davvero.
  const all = new Map([...fixed.sources, ...checked.sources, ...own.sources].map((s) => [s.url, s]));
  const cited = new Set(fixed.sources.map((s) => s.url));
  const { text, truncated } = fixed;
  return { text, truncated, sources: [...all.values()].filter((s) => cited.has(s.url) || text.includes(s.url)), steps, notices };
}
