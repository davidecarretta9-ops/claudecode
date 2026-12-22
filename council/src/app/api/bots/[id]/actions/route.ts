import { checkNow, entriesOf, retryLast, stopWork, summaryOf } from '@/server/bots';
import { getBot, markRead } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  const bot = getBot(userId, id);
  if (!bot) throw new HttpError(404, 'Bot non trovato.');
  const { action } = await body(req);
  if (action === 'check') await checkNow(userId, bot);
  else if (action === 'retry') await retryLast(userId, bot);
  else if (action === 'stop') stopWork(id);
  else if (action === 'read') markRead(id);
  else throw new HttpError(400, 'Richiesta non valida.');
  return Response.json({ bot: summaryOf(getBot(userId, id) ?? bot), entries: entriesOf(id) });
});
