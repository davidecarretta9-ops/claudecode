import { getUser } from '@/server/db';
import { authed, HttpError } from '@/server/http';
import { planLinks } from '@/server/plan-programs';

/** Se Claude e ChatGPT sono collegati con l'abbonamento sul computer dove gira Council. */
export const GET = authed(async (_req, userId) => {
  if (!getUser(userId)?.canPlan) throw new HttpError(403, 'Su questo server gli abbonamenti li può usare solo il proprietario di Council.');
  return Response.json({ links: await planLinks() });
});
