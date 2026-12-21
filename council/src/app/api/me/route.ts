import { getUser, updateUser } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

export const PATCH = authed(async (req, userId) => {
  const data = await body(req);
  const patch: Record<string, boolean> = {};
  for (const k of ['demo', 'onboarded', 'showMetrics']) {
    if (data[k] === undefined) continue;
    if (typeof data[k] !== 'boolean') throw new HttpError(400, 'Richiesta non valida.');
    patch[k] = data[k];
  }
  updateUser(userId, patch);
  return Response.json({ user: getUser(userId) });
});
