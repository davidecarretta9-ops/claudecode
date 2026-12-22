const int = new Intl.NumberFormat('it-IT', { useGrouping: 'always' });

export const formatInt = (n: number) => int.format(n);

const percent = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 });
export const formatPercent = (n: number) => `${percent.format(n)}%`;

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return 'meno di 0,01 $';
  return `${usd.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
}

const startOfDay = (t: number) => new Date(t).setHours(0, 0, 0, 0);

export function dayGroup(t: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / 86_400_000);
  if (days <= 0) return 'Oggi';
  if (days === 1) return 'Ieri';
  if (days < 7) return 'Ultimi 7 giorni';
  return 'Più vecchie';
}

/** Ora per oggi, giorno e mese per il resto. */
export function shortDate(t: number, now = Date.now()): string {
  const d = new Date(t);
  if (startOfDay(t) === startOfDay(now)) return d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
}
