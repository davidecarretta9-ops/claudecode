import { randomUUID } from 'node:crypto';
import { ONLY_FILES, type Attachment } from '@/lib/attachments';
import { finalStep } from '@/lib/turn';
import { MAX_QUESTION } from '@/lib/validation';
import type { ChatSummary, Provider, Turn } from '@/lib/types';
import { behindToday } from './balance';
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

// Ogni passaggio rimanda ai modelli la conversazione: quella più vecchia costa a ogni domanda e serve di rado.
const HISTORY_TURNS = 5;
const HISTORY_CHARS = 12_000;
/** Delle risposte più vecchie delle ultime due basta l'inizio, dove sta la conclusione. */
const OLD_ANSWER = 800;
/** Gli allegati si rimandano solo mentre se ne parla: la domanda di adesso e quelle subito prima. */
const FILE_TURNS = 3;

/** Le domande più recenti che ci stanno. L'ultima c'è sempre. */
export function recent<T extends { question: string; answer: string }>(past: T[]): T[] {
  let size = 0;
  const from = past.findLastIndex((p, i) => {
    size += p.question.length + p.answer.length;
    return past.length - i > HISTORY_TURNS || (size > HISTORY_CHARS && i < past.length - 1);
  });
  return past
    .slice(from + 1)
    .map((p, i, { length }) =>
      i < length - 2 && p.answer.length > OLD_ANSWER ? { ...p, answer: `${p.answer.slice(0, OLD_ANSWER)}\n(Il resto di questa risposta è omesso.)` } : p,
    );
}

/** Avvia la discussione su una domanda e restituisce subito: il seguito arriva dallo stream. */
export function ask(chat: ChatSummary, question: string, attachments: Attachment[], { userId, call, demo, plan }: Voice): Turn {
  const all = listTurns(chat.id, liveTurn).flatMap((t) => {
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
    status: 'running',
    steps: [],
    notices: [],
    createdAt: Date.now(),
  };
  const counted = demo ? call : metered({ userId, area: 'chat', ref: chat.id, plan }, call);
  startRun(turn, history, parts.at(-1), counted, demo ? null : behindToday(userId, plan));
  return turn;
}
