import { nearLimit } from '@/lib/limits';
import { behindOf, type Behind } from '@/lib/tokens';
import { tokensToday } from './db';
import { planUses } from './plan-limits';

/** Chi deve prendersi la parte più grande, perché i due consumino lo stesso nell'arco della giornata. */
export function behindToday(userId: string, plan?: boolean): Behind | null {
  const behind = behindOf(tokensToday(userId));
  return behind && plan && nearLimit(planUses()[behind.provider]) ? null : behind;
}
