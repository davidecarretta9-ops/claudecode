import { assertCode, pendingChanges, workFolder } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed, HttpError } from '@/server/http';

/** Le modifiche della cartella non ancora salvate in Git. */
export const GET = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const session = getCodeSession(userId, id);
  if (!session) throw new HttpError(404, 'Sessione non trovata.');
  return Response.json({ diff: await pendingChanges(workFolder(session.config.folder)) });
});
