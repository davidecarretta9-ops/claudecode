import { parseReply, soloBot, type Bot, type BotStep, type EntryKind, type Source } from '@/lib/bots';
import { otherProvider, PROVIDER_NAME } from '@/lib/catalog';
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

const SIMPLE = /<semplice\s*\/?>/i;
/** Senza chiave, credito o accesso al modello il bot si ferma e lo dice. Per il resto basta uno dei due. */
const isFatal = (e: AppError) => NEEDS_USER.has(e.code) && e.code !== 'too_long';

/**
 * ChatGPT e Claude insieme, per un bot.
 *
 *   1. entrambi preparano una risposta completa, in parallelo
 *   2. uno le confronta e scrive quella finale
 *   3. l'altro la controlla e, se serve, il primo la corregge una volta
 *
 * I bot lavorano spesso, quindi ci si ferma alla prima fase quando basta: messaggi semplici
 * e controlli in cui nessuno dei due ha trovato novità.
 */
export async function answerTogether({ bot, kind, history, task, parts, signal, speak, onStage }: Deps): Promise<Outcome> {
  const writer = bot.provider;
  const partner = otherProvider(writer);
  const steps: BotStep[] = [];
  const notices: string[] = [];
  const log = (step: BotStep['kind'], provider: Provider, more: Partial<BotStep> = {}) =>
    steps.push({ kind: step, provider, model: soloBot(bot, provider).model, ...more });

  const halt = () => {
    if (signal.aborted) throw new CouncilError({ code: 'stopped', message: 'Interrotto.' });
  };
  const inner = new AbortController();
  const linked = AbortSignal.any([signal, inner.signal]);
  let fatal: AppError | undefined;
  const draft = async (provider: Provider): Promise<BotCallResult | AppError> => {
    const ask = prompts.draftTask(task, PROVIDER_NAME[otherProvider(provider)]);
    try {
      return await speak('draft', provider, [...history, { role: 'user', content: ask, parts }], linked);
    } catch (e) {
      halt();
      if (inner.signal.aborted) return fatal!;
      const error = toAppError(e, provider);
      if (isFatal(error)) {
        fatal = error;
        inner.abort(); // inutile pagare l'altro per una risposta che non si userà
      }
      return error;
    }
  };
  const [own, others] = await Promise.all([draft(writer), draft(partner)]);
  halt();
  if (fatal) throw new CouncilError(fatal);

  const usable = (r: BotCallResult | AppError): r is BotCallResult => 'usage' in r;
  /** Si ferma alla prima fase, con la risposta già pronta di uno dei due. */
  const settle = (r: BotCallResult): Outcome => ({ text: r.text, truncated: r.truncated, sources: r.sources, steps, notices });

  if (!usable(own) || !usable(others)) {
    const alone = usable(own) ? own : usable(others) ? others : null;
    if (!alone) throw new CouncilError(own as AppError);
    const failed = (usable(own) ? others : own) as AppError;
    notices.push(`${failed.message} Questa risposta è solo di ${PROVIDER_NAME[usable(own) ? writer : partner]}.`);
    return settle(alone);
  }

  if (SIMPLE.test(own.text)) return settle(own);
  const read = [parseReply(own.text), parseReply(others.text)];
  if (kind === 'check' && read.every((r) => !r.message)) return settle(own);
  log('draft', writer, { text: read[0].message || read[0].quiet || '' });
  log('draft', partner, { text: read[1].message || read[1].quiet || '' });

  onStage(`${PROVIDER_NAME[writer]} confronta le due risposte`);
  const talk: Messages = [
    ...history,
    { role: 'user', content: prompts.draftTask(task, PROVIDER_NAME[partner]), parts },
    { role: 'assistant', content: own.text },
    { role: 'user', content: prompts.mergeTask(others.text, others.sources, PROVIDER_NAME[partner]) },
  ];
  const attempt = async (stage: BotStep['kind'], provider: Provider, messages: Messages) => {
    try {
      const r = await speak(stage, provider, messages, signal);
      return r.text.trim() ? r : null;
    } catch (e) {
      halt();
      toAppError(e, provider); // registra gli errori imprevisti
      return null;
    }
  };

  let final = await attempt('final', writer, talk);
  if (!final) {
    notices.push(`Il confronto non è riuscito: questa risposta è solo di ${PROVIDER_NAME[writer]}.`);
    return settle(own);
  }
  log('final', writer);

  onStage(`${PROVIDER_NAME[partner]} controlla la risposta`);
  const checked = await attempt('review', partner, [
    ...history,
    { role: 'user', content: prompts.draftTask(task, PROVIDER_NAME[writer]), parts },
    { role: 'assistant', content: others.text },
    { role: 'user', content: prompts.reviewTask(final.text, final.sources, PROVIDER_NAME[writer]) },
  ]);
  const found = [final];
  if (!checked) {
    log('review', partner, { failed: true });
    notices.push(`${PROVIDER_NAME[partner]} non ha potuto controllare questa risposta.`);
  } else {
    const verdict = parseVerdict(checked.text);
    log('review', partner, verdict);
    if (!verdict.agrees) {
      onStage(`${PROVIDER_NAME[writer]} rivede la risposta`);
      const fixed = await attempt('fix', writer, [
        ...talk,
        { role: 'assistant', content: final.text },
        { role: 'user', content: prompts.fixTask(verdict.text, checked.sources, PROVIDER_NAME[partner]) },
      ]);
      log('fix', writer, fixed ? {} : { failed: true });
      if (fixed) {
        found.push(fixed, checked);
        final = fixed;
      } else notices.push(`${PROVIDER_NAME[partner]} aveva delle osservazioni, ma la correzione non è riuscita.`);
    }
  }

  // Tra le fonti trovate dai due si mostrano quelle che la risposta finale usa davvero.
  const all = new Map([...final.sources, ...found.flatMap((r) => r.sources), ...own.sources, ...others.sources].map((s) => [s.url, s]));
  const cited = new Set(final.sources.map((s) => s.url));
  const { text, truncated } = final;
  return { text, truncated, sources: [...all.values()].filter((s) => cited.has(s.url) || text.includes(s.url)), steps, notices };
}
