import { parseCodeConfig } from '@/lib/code';
import { startSession } from '@/server/code';
import { assertCode } from '@/server/code-access';
import { authed, body, HttpError } from '@/server/http';

export const POST = authed(async (req, userId) => {
  assertCode(req, userId);
  const data = await body(req);
  const config = parseCodeConfig(data.config);
  if (typeof config === 'string') throw new HttpError(400, config);
  return Response.json(await startSession(userId, config, data.prompt, data.files, data.guide));
});
