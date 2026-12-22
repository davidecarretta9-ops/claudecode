import { followTask, liveTask } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed, HttpError } from '@/server/http';
import { liveStream } from '@/server/sse';

export const GET = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const task = liveTask(id);
  if (!task) return new Response(null, { status: 204 });
  if (!getCodeSession(userId, task.sessionId)) throw new HttpError(404, 'Lavoro non trovato.');
  return liveStream(req, (listener) => {
    const sub = followTask(id, listener);
    return sub && { snapshot: { type: 'snapshot', task: sub.task }, unfollow: sub.unfollow };
  });
});
