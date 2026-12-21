import { getChat } from '@/server/db';
import { authed, HttpError } from '@/server/http';
import { liveTurn, stopRun } from '@/server/runs';

export const POST = authed<{ id: string }>(async (_req, userId, { id }) => {
  const turn = liveTurn(id);
  if (turn && !getChat(userId, turn.chatId)) throw new HttpError(404, 'Discussione non trovata.');
  return Response.json({ stopped: stopRun(id) });
});
