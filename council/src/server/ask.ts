import { randomUUID } from 'node:crypto';
import { ONLY_FILES, type Attachment } from '@/lib/attachments';
import { needsGuide } from '@/lib/task';
import { finalStep } from '@/lib/turn';
import { MAX_QUESTION } from '@/lib/validation';
import type { ChatSummary, Provider, Turn } from '@/lib/types';
import { getUser, listTurns } from './db';
import { demoCaller } from './demo';
import { materials } from './files';
import { HttpError } from './http';
import { loadKey } from './keys';
import { metered } from './meter';
import { planCaller } from './plan-callers';
import { assertPlan } from './plan-programs';
import { liveCaller, type Caller } from './providers';
import { liveTurn, startRun } from './runs';

/** Il testo può mancare se c'è almeno un allegato. */
export function parseQuestion(raw: unknown, files: Attachment[] = []): string {
  const q = typeof raw === 'string' ? raw.trim() : '';
  if (!q && !files.length) throw new HttpError(400, 'Scrivi una domanda.');
  if (q.length > MAX_QUESTION) throw new HttpError(400, 'La domanda è troppo lunga.');
  return q;
}

/** Cosa ha scelto l'utente per questa richiesta. Se non ha scelto, decide `needsGuide`. */
export const parseGuide = (raw: unknown) => (typeof raw === 'boolean' ? raw : undefined);

interface Voice {
  userId: string;
  call: Caller;
  demo: boolean;
  plan?: boolean;
}

/** Sceglie tra abbonamenti, chiavi API e demo. Non passa mai di nascosto da uno all'altro: se manca qualcosa c'è un errore chiaro. */
export async function callerFor(userId: string): Promise<Voice> {
  const user = getUser(userId);
  if (user?.demo) return { userId, call: demoCaller, demo: true };
  if (user?.source === 'plan') {
    await assertPlan();
    return { userId, call: planCaller, demo: false, plan: true };
  }
  const openai = loadKey(userId, 'openai');
  const anthropic = loadKey(userId, 'anthropic');
  if (!openai || !anthropic) {
    const missing = [!openai && 'OpenAI', !anthropic && 'Anthropic'].filter(Boolean).join(' e ');
    throw new HttpError(409, `Manca la chiave API di ${missing}. Aggiungila dalle impostazioni o attiva la modalità demo.`);
  }
  return { userId, call: liveCaller({ openai, anthropic } satisfies Record<Provider, string>), demo: false };
}

// I modelli ricevono la conversazione com'è. Il tetto serve solo a non superare ciò che possono leggere.
const HISTORY_CHARS = 400_000;
/** Gli allegati si rimandano solo mentre se ne parla: la domanda di adesso e quelle subito prima. */
const FILE_TURNS = 3;

/** Le domande più recenti che ci stanno. L'ultima c'è sempre. */
export function recent<T extends { question: string; answer: string }>(past: T[]): T[] {
  let size = 0;
  const from = past.findLastIndex((p, i) => {
    size += p.question.length + p.answer.length;
    return size > HISTORY_CHARS && i < past.length - 1;
  });
  return past.slice(from + 1);
}

/** Avvia la discussione su una domanda e restituisce subito: il seguito arriva dallo stream. */
export function ask(chat: ChatSummary, question: string, attachments: Attachment[], { userId, call, demo, plan }: Voice, guide?: boolean): Turn {
  const before = listTurns(chat.id, liveTurn);
  const all = before.flatMap((t) => {
    const answer = t.status === 'done' ? finalStep(t)?.text : undefined;
    // Le risposte demo non devono finire nel contesto dei modelli veri.
    return answer && t.demo === demo ? [{ question: t.question || ONLY_FILES, answer, files: t.attachments }] : [];
  });
  const past = recent(all);
  const parts = materials([...past.map((p) => p.files), attachments], FILE_TURNS);
  const history = past.map(({ question, answer }, i) => ({ question, answer, parts: parts[i] }));
  const turn: Turn = {
    id: randomUUID(),
    chatId: chat.id,
    question,
    ...(attachments.length && { attachments }),
    config: chat.config,
    demo,
    ...(plan && { plan }),
    ...(chat.config.mode === 'split' && { guide: needsGuide(question, attachments.length, before, guide) }),
    status: 'running',
    steps: [],
    notices: [],
    createdAt: Date.now(),
  };
  const counted = demo ? call : metered({ userId, area: 'chat', ref: chat.id, plan }, call);
  startRun(turn, history, parts.at(-1), counted);
  return turn;
}
