import { continueSession } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { getCodeSession } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  assertCode(req, userId);
  const session = getCodeSession(userId, id);
  if (!session) throw new HttpError(404, 'Sessione non trovata.');
  const data = await body(req);
  return Response.json(await continueSession(userId, session, data.prompt, data.files, data.guide));
});
