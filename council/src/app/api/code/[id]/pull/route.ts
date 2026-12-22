import { requestPull } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed, HttpError } from '@/server/http';

/** Apre su GitHub la richiesta di modifica con il lavoro della sessione. */
export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const session = getCodeSession(userId, id);
  if (!session) throw new HttpError(404, 'Sessione non trovata.');
  return Response.json({ task: await requestPull(userId, session) });
});
