import { parseLook, type Look } from '@/lib/look';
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
  let look: Look | undefined;
  if (data.look !== undefined) {
    look = parseLook(data.look) ?? undefined;
    if (!look) throw new HttpError(400, 'Aspetto non valido.');
  }
  const { source } = data;
  if (source !== undefined && source !== 'api' && source !== 'plan') throw new HttpError(400, 'Richiesta non valida.');
  if (source === 'plan' && !getUser(userId)?.canPlan) {
    throw new HttpError(403, 'Su questo server gli abbonamenti li può usare solo il proprietario di Council.');
  }
  updateUser(userId, { ...patch, look, source });
  return Response.json({ user: getUser(userId) });
});
