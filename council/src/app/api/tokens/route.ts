import { tokenReport } from '@/server/db';
import { authed } from '@/server/http';
import { workingNow } from '@/server/meter';
import type { TokenReport } from '@/lib/tokens';

/** Token usati. `?di=` indica la conversazione aperta. */
export const GET = authed(async (req, userId) => {
  const report: TokenReport = { ...tokenReport(userId, new URL(req.url).searchParams.get('di')), working: workingNow(userId) };
  return Response.json(report);
});
