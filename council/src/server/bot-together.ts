import { roughTokens } from '@/lib/tokens';
import { soloBot, type Bot, type BotStep, type Source } from '@/lib/bots';
import { BRAIN, HAND, lightEffort, PROVIDER_NAME } from '@/lib/catalog';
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
}
type Messages = BotCall['messages'];

interface Deps {
  bot: Bot;
  /** Falso se non c'è nulla da decidere: controlli e promemoria seguono già l'incarico, i saluti non ne hanno bisogno. */
  guide: boolean;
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

/** A chi dà le indicazioni bastano gli ultimi messaggi. */
const GUIDE_HISTORY = 4;

/** Senza chiave, credito o accesso al modello il bot si ferma e lo dice, invece di far fare tutto il lavoro a Claude. */
const isFatal = (e: AppError) => NEEDS_USER.has(e.code) && e.code !== 'too_long';

/**
 * ChatGPT e Claude insieme, per un bot: Claude dice in poche righe come procedere, ChatGPT cerca e scrive.
 * Se Claude non risponde ChatGPT lavora da solo; se ChatGPT ha un problema passeggero lo sostituisce Claude.
 */
export async function answerTogether({ bot, guide, history, task, parts, signal, speak, onStage }: Deps): Promise<Outcome> {
  const steps: BotStep[] = [];
  const notices: string[] = [];
  const usable = (r: BotCallResult | AppError): r is BotCallResult => 'usage' in r;

  const attempt = async (kind: BotStep['kind'], provider: Provider, voice: Voice, content: string, past = history): Promise<BotCallResult | AppError> => {
    let r: BotCallResult | AppError;
    try {
      r = await speak(kind, provider, [...past, { role: 'user', content, parts }], signal, voice);
      if (!r.text.trim()) r = { code: 'internal', provider, message: `${PROVIDER_NAME[provider]} non ha scritto nulla.` };
    } catch (e) {
      if (signal.aborted) throw new CouncilError({ code: 'stopped', message: 'Interrotto.' });
      r = toAppError(e, provider);
    }
    if (usable(r)) steps.push({ kind, provider, model: voice.model, usage: r.usage, talk: roughTokens(content.length - task.length) });
    else if (kind === 'split') steps.push({ kind, provider, model: voice.model, failed: true });
    return r;
  };

  let job = task;
  if (guide) {
    onStage(`${PROVIDER_NAME[BRAIN]} decide come procedere`);
    const { model, effort } = soloBot(bot, BRAIN);
    const past = history.slice(-GUIDE_HISTORY);
    while (past[0]?.role === 'assistant') past.shift();
    const said = await attempt('split', BRAIN, { model, effort: lightEffort(effort), web: false }, prompts.guideTask(task), past);
    // Le sezioni del formato qui non servono: se ne ha usata una resta solo il testo.
    const note = usable(said) ? said.text.replace(/<[^>]*>/g, '').trim() : '';
    if (note) {
      steps.at(-1)!.text = note;
      job = prompts.guidedTask(task, note);
    } else notices.push(`${usable(said) ? '' : `${said.message} `}${PROVIDER_NAME[HAND]} ha lavorato senza le indicazioni di ${PROVIDER_NAME[BRAIN]}.`);
  }

  onStage(`${PROVIDER_NAME[HAND]} lavora alla risposta`);
  let author = HAND;
  let done = await attempt('final', author, soloBot(bot, author), job);
  const first = done;
  if (!usable(done) && !isFatal(done)) {
    author = BRAIN;
    notices.push(`${done.message} La risposta l’ha scritta ${PROVIDER_NAME[author]}.`);
    done = await attempt('final', author, soloBot(bot, author), job);
  }
  if (!usable(done)) throw new CouncilError(usable(first) ? done : first);
  return { text: done.text, truncated: done.truncated, sources: done.sources, steps, notices, model: soloBot(bot, author).model };
}
