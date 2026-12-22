import { cloudLinks } from '@/server/cloud-agents';
import { assertCode } from '@/server/code-access';
import { authed } from '@/server/http';

/** Cosa è collegato per lavorare nel cloud. */
export const GET = authed(async (req, userId) => {
  assertCode(req, userId);
  return Response.json({ links: await cloudLinks(userId) });
});
