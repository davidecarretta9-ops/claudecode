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

/** Token di un testo, a occhio: quattro caratteri l'uno. */
export const roughTokens = (chars: number) => Math.max(0, Math.round(chars / 4));

/** A cosa serve un intervento, quando sono in due. */
export type Purpose = 'talk' | 'work' | 'join';

/** Token usati da un intervento. */
export interface Spent {
  purpose: Purpose;
  usage?: Usage;
  talk?: number;
}

export interface SpentTable {
  rows: { purpose: Purpose; usage: Usage }[];
  total: Usage;
  /** Quanta parte dell'ingresso è ciò che si sono scritti. */
  talk: number;
}

/** Dove sono finiti i token di un lavoro in due. Null se non si sa ancora nulla. */
export function spentTable(steps: Spent[]): SpentTable | null {
  const known = steps.filter((s) => s.usage && tokensOf(s.usage) > 0);
  if (!known.length) return null;
  const sum = (list: Spent[]) => list.reduce((u, s) => addUsage(u, s.usage!), NO_USE);
  const rows = (['talk', 'work', 'join'] as const)
    .map((purpose) => ({ purpose, usage: sum(known.filter((s) => s.purpose === purpose)) }))
    .filter((r) => tokensOf(r.usage) > 0);
  return { rows, total: sum(known), talk: known.reduce((n, s) => n + (s.talk ?? 0), 0) };
}

export const usageOf = (table: TokenTable, provider: Provider) => Object.values(table[provider]).reduce(addUsage, NO_USE);

/** Chi oggi ha lavorato meno, e di quanto. */
export interface Behind {
  provider: Provider;
  /** L'altro ha usato almeno una volta e mezza i suoi token. */
  far: boolean;
}

/** Null se sono quasi pari o se hanno appena cominciato: poche migliaia di token non dicono nulla. */
export function behindOf(used: Record<Provider, number>): Behind | null {
  const provider = used.openai < used.anthropic ? 'openai' : 'anthropic';
  const [less, more] = [used.openai, used.anthropic].sort((a, b) => a - b);
  if (more < 10_000 || more < less * 1.1) return null;
  return { provider, far: more >= less * 1.5 };
}

/** Come dirlo a chi divide il lavoro. */
export const shareRule = (behind: Behind | null | undefined, names: Record<Provider, string>) =>
  behind
    ? `Oggi ${names[behind.provider]} ha lavorato ${behind.far ? 'molto ' : ''}meno: per pareggiare, la sua parte deve essere ${behind.far ? 'circa il doppio dell’altra' : 'un po’ più grande'}.`
    : 'Le due parti devono pesare uguale.';

/** A chi affidare un lavoro che non si divide. */
export const aloneRule = (behind: Behind | null | undefined, names: Record<Provider, string>, fallback: Provider) =>
  `scegli chi dei due è più adatto; se va bene uno qualsiasi, ${names[behind?.provider ?? fallback]}${behind ? ', che oggi ha lavorato meno' : ''}.`;
