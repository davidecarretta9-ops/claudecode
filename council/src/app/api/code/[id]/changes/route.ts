import { cloudChanges } from '@/server/code';
import { assertCode, pendingChanges, workFolder } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed, HttpError } from '@/server/http';

/** Le modifiche della cartella non ancora salvate in Git, o quelle fatte nel cloud. */
export const GET = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const session = getCodeSession(userId, id);
  if (!session) throw new HttpError(404, 'Sessione non trovata.');
  if (session.config.cloud) return Response.json({ diff: await cloudChanges(userId, session) });
  return Response.json({ diff: await pendingChanges(workFolder(session.config.folder)) });
});
