import { randomUUID } from 'node:crypto';
import { ONLY_FILES, type Attachment } from '@/lib/attachments';
import { finalStep } from '@/lib/turn';
import { MAX_QUESTION } from '@/lib/validation';
import type { ChatSummary, Provider, Turn } from '@/lib/types';
import { getUser, listTurns } from './db';
import { demoCaller } from './demo';
import { materials } from './files';
import { HttpError } from './http';
import { loadKey } from './keys';
import { liveCaller, type Caller } from './providers';
import { liveTurn, startRun } from './runs';

/** Il testo può mancare se c'è almeno un allegato. */
export function parseQuestion(raw: unknown, files: Attachment[] = []): string {
  const q = typeof raw === 'string' ? raw.trim() : '';
  if (!q && !files.length) throw new HttpError(400, 'Scrivi una domanda.');
  if (q.length > MAX_QUESTION) throw new HttpError(400, 'La domanda è troppo lunga.');
  return q;
}

/** Sceglie tra modelli reali e demo. La demo non parte mai di nascosto: senza chiavi c'è un errore chiaro. */
export function callerFor(userId: string): { call: Caller; demo: boolean } {
  if (getUser(userId)?.demo) return { call: demoCaller, demo: true };
  const openai = loadKey(userId, 'openai');
  const anthropic = loadKey(userId, 'anthropic');
  if (!openai || !anthropic) {
    const missing = [!openai && 'OpenAI', !anthropic && 'Anthropic'].filter(Boolean).join(' e ');
    throw new HttpError(409, `Manca la chiave API di ${missing}. Aggiungila dalle impostazioni o attiva la modalità demo.`);
  }
  return { call: liveCaller({ openai, anthropic } satisfies Record<Provider, string>), demo: false };
}

/** Avvia la discussione su una domanda e restituisce subito: il seguito arriva dallo stream. */
export function ask(chat: ChatSummary, question: string, attachments: Attachment[], { call, demo }: { call: Caller; demo: boolean }): Turn {
  const past = listTurns(chat.id, liveTurn).flatMap((t) => {
    const answer = t.status === 'done' ? finalStep(t)?.text : undefined;
    // Le risposte demo non devono finire nel contesto dei modelli veri.
    return answer && t.demo === demo ? [{ question: t.question || ONLY_FILES, answer, files: t.attachments }] : [];
  });
  const parts = materials([...past.map((p) => p.files), attachments]);
  const history = past.map(({ question, answer }, i) => ({ question, answer, parts: parts[i] }));
  const turn: Turn = {
    id: randomUUID(),
    chatId: chat.id,
    question,
    ...(attachments.length && { attachments }),
    config: chat.config,
    demo,
    status: 'running',
    steps: [],
    notices: [],
    createdAt: Date.now(),
  };
  startRun(turn, history, parts.at(-1), call);
  return turn;
}
