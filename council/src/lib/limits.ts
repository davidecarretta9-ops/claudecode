import type { Provider } from './types';

/** Un limite di utilizzo dell'abbonamento, che si azzera da solo dopo un certo tempo. */
export interface PlanLimit {
  /** `short` e `week` sono quelli che valgono per tutti i modelli. */
  id: string;
  label: string;
  /** Percentuale usata, comprese le app ufficiali e gli altri dispositivi. */
  used: number;
  /** Punti percentuali saliti mentre Council lavorava. È una stima: in quei momenti potresti usare anche altro. */
  council: number;
  resetsAt: number | null;
}

export interface PlanUse {
  /** Null finché non arriva la prima lettura. */
  at: number | null;
  limits: PlanLimit[];
  /** L'ultima lettura non è riuscita. */
  failed: boolean;
}
export type PlanUses = Record<Provider, PlanUse>;

export type Reading = Omit<PlanLimit, 'council'>;

const HOUR = 3_600_000;

export const SHORT = 'short';
export const WEEK = 'week';

/** Nome di un limite in base alla sua durata. */
export function limitOf(minutes: number | null, fallback: string): Pick<PlanLimit, 'id' | 'label'> {
  if (minutes === 7 * 24 * 60) return { id: WEEK, label: 'Settimana' };
  if (minutes === null) return { id: fallback, label: 'Limite' };
  if (minutes <= 24 * 60) return { id: SHORT, label: minutes % 60 ? `${minutes} minuti` : minutes === 60 ? '1 ora' : `${minutes / 60} ore` };
  return { id: `${minutes}m`, label: `${Math.round(minutes / 1440)} giorni` };
}

/** Chi dei due ha più margine nell'abbonamento. Null se non si sa o se la differenza è piccola. */
export function roomier(uses: PlanUses): Provider | null {
  const used = (p: Provider) => Math.max(...uses[p].limits.filter((l) => l.id === SHORT || l.id === WEEK).map((l) => l.used));
  const gap = used('openai') - used('anthropic'); // senza letture è -Infinity: la differenza non è un numero finito
  return !Number.isFinite(gap) || Math.abs(gap) < 15 ? null : gap > 0 ? 'anthropic' : 'openai';
}

const points = (n: number) => Math.round(n * 10) / 10;

/** Confronta due letture. `ours`: tra l'una e l'altra Council stava lavorando. */
export function compareLimits(before: PlanLimit[], now: Reading[], ours: boolean, at = Date.now()): PlanLimit[] {
  return now.map((r) => {
    const b = before.find((x) => x.id === r.id);
    if (!b) return { ...r, council: 0 };
    // L'ora in cui si azzera può spostarsi anche da sola: conta solo se è passata o se l'usato è sceso.
    const moved = r.resetsAt !== null && b.resetsAt !== null && r.resetsAt - b.resetsAt > HOUR / 2;
    const restarted = moved && (b.resetsAt! <= at || r.used < b.used);
    const council = restarted ? (ours ? r.used : 0) : b.council + (ours ? Math.max(0, r.used - b.used) : 0);
    return { ...r, council: Math.min(points(council), r.used) };
  });
}
