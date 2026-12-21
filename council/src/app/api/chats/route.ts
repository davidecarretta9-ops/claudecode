import { randomUUID } from 'node:crypto';
import { parseConfig } from '@/lib/catalog';
import { titleFrom } from '@/lib/turn';
import { ask, callerFor, parseQuestion } from '@/server/ask';
import { createChat } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

/** La sessione nasce insieme alla sua prima domanda: niente sessioni vuote nella cronologia. */
export const POST = authed(async (req, userId) => {
  const data = await body(req);
  const config = parseConfig(data.config);
  if (!config) throw new HttpError(400, 'Configurazione non valida. Riapri la configurazione della sessione.');
  const question = parseQuestion(data.question);
  const caller = callerFor(userId);
  const chat = createChat(userId, randomUUID(), titleFrom(question), config);
  const turn = ask(chat, question, caller);
  return Response.json({ chat, turn });
});
