import { parseCodeConfig } from '@/lib/code';
import { configureSession, liveTask, removeSession, summaryOf } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { getCodeSession, listCodeTasks } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

type Params = { id: string };

function find(req: Request, userId: string, id: string) {
  assertCode(req, userId);
  const session = getCodeSession(userId, id);
  if (!session) throw new HttpError(404, 'Sessione non trovata.');
  return session;
}

export const GET = authed<Params>(async (req, userId, { id }) => {
  const session = find(req, userId, id);
  return Response.json({ session: summaryOf(session), tasks: listCodeTasks(id, liveTask) });
});

export const PATCH = authed<Params>(async (req, userId, { id }) => {
  const session = find(req, userId, id);
  const data = await body(req);
  const config = data.config === undefined ? undefined : parseCodeConfig(data.config);
  if (typeof config === 'string') throw new HttpError(400, config);
  const title = typeof data.title === 'string' ? data.title.trim().slice(0, 120) || undefined : undefined;
  return Response.json({ session: configureSession(session, { title, config }) });
});

export const DELETE = authed<Params>(async (req, userId, { id }) => {
  find(req, userId, id);
  removeSession(id);
  return Response.json({ ok: true });
});
