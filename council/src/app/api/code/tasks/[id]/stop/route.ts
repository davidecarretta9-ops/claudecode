import { liveTask, stopTask } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed } from '@/server/http';

export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const task = liveTask(id);
  if (task && getCodeSession(userId, task.sessionId)) stopTask(id);
  return Response.json({ ok: true });
});
