import { getUser, tokenReport } from '@/server/db';
import { authed } from '@/server/http';
import { workingNow } from '@/server/meter';
import { planUses } from '@/server/plan-limits';
import type { TokenReport } from '@/lib/tokens';

/** Token usati e limiti degli abbonamenti. `?di=` indica la conversazione aperta. */
export const GET = authed(async (req, userId) => {
  const user = getUser(userId);
  const report: TokenReport = {
    ...tokenReport(userId, new URL(req.url).searchParams.get('di')),
    working: workingNow(userId),
    plans: user?.canPlan && user.source === 'plan' && !user.demo ? planUses() : null,
  };
  return Response.json(report);
});
