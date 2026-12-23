import { formatInt, formatPercent } from '@/lib/format';
import { spentTable, tokensOf, type Purpose, type Spent } from '@/lib/tokens';
import type { Usage } from '@/lib/types';

// Dove vanno i token quando ChatGPT e Claude lavorano insieme. Serve in Chat, in Code e nei bot.

const entering = (u: Usage) => u.input + u.cacheWrite + u.cacheRead;

/** I token di un messaggio, che salgono mentre arriva. */
export function SpentLine({ usage: u }: { usage?: Usage }) {
  if (!u || !tokensOf(u)) return null;
  return (
    <span className="text-muted tabular-nums">
      Ingresso {formatInt(entering(u))}
      {u.cacheRead > 0 && ` (${formatInt(u.cacheRead)} riletti)`}, uscita {formatInt(u.output)}
    </span>
  );
}

const PURPOSE: Record<Purpose, string> = {
  talk: 'Decidere e confrontarsi',
  work: 'Fare il lavoro',
  join: 'Unire il risultato',
};

/** Il conto di tutto il lavoro, in fondo alla tavola rotonda. */
export function SpentSummary({ steps }: { steps: Spent[] }) {
  const table = spentTable(steps);
  if (!table) return null;
  const { rows, total, talk } = table;
  const cells = (u: Usage) => [u.input + u.cacheWrite, u.cacheRead, u.output];
  const share = (talk / Math.max(1, entering(total))) * 100;
  return (
    <section className="mx-3 mb-5 rounded-[20px] bg-black/20 px-4 py-3.5 text-sm tabular-nums sm:mx-5" aria-label="Dove vanno i token">
      <div className="overflow-x-auto">
        <table className="w-full text-right">
          <thead className="text-muted">
            <tr className="align-bottom [&>th]:pb-1.5 [&>th]:pl-3 [&>th]:font-medium">
              <th className="pl-0! text-left font-semibold! text-text">Dove vanno i token</th>
              <th>Nuovi</th>
              <th>Riletti</th>
              <th>Uscita</th>
            </tr>
          </thead>
          <tbody>
            {[...rows.map((r) => ({ label: PURPOSE[r.purpose], usage: r.usage, all: false })), { label: 'Totale', usage: total, all: true }].map((r) => (
              <tr key={r.label} className={r.all ? 'border-t border-line font-semibold' : 'border-t border-line'}>
                <th className={r.all ? 'py-1.5 text-left' : 'py-1.5 text-left font-normal text-muted'}>{r.label}</th>
                {cells(r.usage).map((n, i) => (
                  <td key={i} className="py-1.5 pl-3">
                    {formatInt(n)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-muted">
        Ciò che si sono scritti pesa circa {formatInt(talk)} token, {share < 1 ? 'meno dell’1%' : `il ${formatPercent(Math.min(100, Math.round(share)))}`}{' '}
        dell’ingresso. Il resto sono le istruzioni fisse dei programmi, la conversazione e i file letti, rimandati a ogni passaggio. I riletti costano molto meno.
      </p>
    </section>
  );
}
