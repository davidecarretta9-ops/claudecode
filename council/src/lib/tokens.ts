import type { PlanUses } from './limits';
import type { Provider, Usage } from './types';

export type TokenArea = 'chat' | 'bot' | 'code';
export type Period = 'today' | 'week' | 'month';

export type TokenTable = Record<Provider, Partial<Record<TokenArea, Usage>>>;

/** Token usati da un account. */
export interface TokenReport {
  periods: Record<Period, TokenTable>;
  /** La conversazione aperta (sessione, bot o sessione di Code). */
  here: { id: string; use: Record<Provider, number> } | null;
  /** Interventi in corso adesso. */
  working: Record<Provider, number>;
  /** Quanto è stato usato degli abbonamenti. Null con le chiavi API. */
  plans: PlanUses | null;
}

export const NO_USE: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

const combine = (a: Usage, b: Usage, sign: 1 | -1): Usage => ({
  input: a.input + sign * b.input,
  cacheRead: a.cacheRead + sign * b.cacheRead,
  cacheWrite: a.cacheWrite + sign * b.cacheWrite,
  output: a.output + sign * b.output,
});
export const addUsage = (a: Usage, b: Usage) => combine(a, b, 1);
export const subtractUsage = (a: Usage, b: Usage) => combine(a, b, -1);

export const tokensOf = (u: Usage) => u.input + u.cacheRead + u.cacheWrite + u.output;

export const usageOf = (table: TokenTable, provider: Provider) => Object.values(table[provider]).reduce(addUsage, NO_USE);
