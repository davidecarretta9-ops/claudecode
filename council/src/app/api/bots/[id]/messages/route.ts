import { MAX_MESSAGE } from '@/lib/bots';
import { assertReady, entriesOf, say, summaryOf } from '@/server/bots';
import { getBot, getUser } from '@/server/db';
import { claim } from '@/server/files';
import { authed, body, HttpError } from '@/server/http';

export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  const bot = getBot(userId, id);
  if (!bot) throw new HttpError(404, 'Bot non trovato.');
  const { text, files } = await body(req);
  const message = typeof text === 'string' ? text.trim() : '';
  if (message.length > MAX_MESSAGE) throw new HttpError(400, 'Il messaggio è troppo lungo.');
  await assertReady(userId, bot);
  const attachments = claim(userId, id, files, !!getUser(userId)?.demo);
  if (!message && !attachments.length) throw new HttpError(400, 'Scrivi un messaggio.');
  say(userId, bot, message, attachments);
  return Response.json({ bot: summaryOf(bot), entries: entriesOf(id) });
});
