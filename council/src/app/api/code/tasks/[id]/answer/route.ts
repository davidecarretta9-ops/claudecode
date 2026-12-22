import { answerTask, liveTask } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

/** Risposta a una richiesta di permesso. */
export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const { ask, allow, always, auto } = await body(req);
  const task = liveTask(id);
  const mine = task && getCodeSession(userId, task.sessionId);
  // Solo un `true` esplicito vale come permesso.
  if (!mine || typeof ask !== 'string' || !answerTask(id, ask, { allow: allow === true, always: always === true, auto: auto === true })) {
    throw new HttpError(409, 'Questa richiesta non è più in attesa.');
  }
  return Response.json({ ok: true });
});
