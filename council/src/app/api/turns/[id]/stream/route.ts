import { getChat } from '@/server/db';
import { authed, HttpError } from '@/server/http';
import { follow, liveTurn } from '@/server/runs';
import { liveStream } from '@/server/sse';

export const GET = authed<{ id: string }>(async (req, userId, { id }) => {
  const turn = liveTurn(id);
  // 204 dice a EventSource di non riprovare: la discussione è finita, lo stato è nel database.
  if (!turn) return new Response(null, { status: 204 });
  if (!getChat(userId, turn.chatId)) throw new HttpError(404, 'Discussione non trovata.');
  return liveStream(req, (listener) => {
    const sub = follow(id, listener);
    return sub && { snapshot: { type: 'snapshot', turn: sub.turn }, unfollow: sub.unfollow };
  });
});
