import { randomUUID } from 'node:crypto';
import { chatTeam, parseConfig } from '@/lib/catalog';
import { titleFrom } from '@/lib/turn';
import { ask, callerFor, parseGuide, parseQuestion } from '@/server/ask';
import { createChat } from '@/server/db';
import { claim } from '@/server/files';
import { authed, body, HttpError } from '@/server/http';

/** La sessione nasce insieme alla sua prima domanda: niente sessioni vuote nella cronologia. */
export const POST = authed(async (req, userId) => {
  const data = await body(req);
  const config = parseConfig(data.config);
  if (!config) throw new HttpError(400, 'Configurazione non valida. Riapri la configurazione della sessione.');
  const caller = await callerFor(userId, chatTeam(config));
  const id = randomUUID();
  // Prima il testo: se non va bene gli allegati devono restare disponibili per riprovare.
  parseQuestion(data.question, Array.isArray(data.files) ? data.files : []);
  const files = claim(userId, id, data.files, caller.demo);
  const question = parseQuestion(data.question, files);
  const chat = createChat(userId, id, titleFrom(question || files[0].name), config);
  const turn = ask(chat, question, files, caller, parseGuide(data.guide));
  return Response.json({ chat, turn });
});
