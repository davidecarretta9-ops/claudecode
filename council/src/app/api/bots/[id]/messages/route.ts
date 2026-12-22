import { MAX_MESSAGE } from '@/lib/bots';
import { entriesOf, say, summaryOf } from '@/server/bots';
import { getBot } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  const bot = getBot(userId, id);
  if (!bot) throw new HttpError(404, 'Bot non trovato.');
  const { text } = await body(req);
  const message = typeof text === 'string' ? text.trim() : '';
  if (!message) throw new HttpError(400, 'Scrivi un messaggio.');
  if (message.length > MAX_MESSAGE) throw new HttpError(400, 'Il messaggio è troppo lungo.');
  say(userId, bot, message);
  return Response.json({ bot: summaryOf(bot), entries: entriesOf(id) });
});
