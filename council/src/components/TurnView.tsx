'use client';

import { AlertTriangle, Check, Copy, Info } from 'lucide-react';
import { memo, useState } from 'react';
import { EFFORT_LABEL, modelName, PROVIDER_NAME } from '@/lib/catalog';
import { formatCost, formatDuration, formatInt } from '@/lib/format';
import { finalStep, totals } from '@/lib/turn';
import type { ErrorCode, Step, Turn, Usage } from '@/lib/types';
import { Markdown, useCopy } from './Markdown';
import { Roundtable } from './Roundtable';
import { Button, cx, Mark } from './ui';

const KEY_ERRORS: ErrorCode[] = ['invalid_key', 'missing_key', 'forbidden'];

export const TurnView = memo(function TurnView({
  turn,
  isLast,
  showMetrics,
  onRetry,
  onSettings,
  onConfig,
}: {
  turn: Turn;
  isLast: boolean;
  showMetrics: boolean;
  onRetry: () => void;
  onSettings: () => void;
  onConfig: () => void;
}) {
  const answer = finalStep(turn);
  return (
    <article className="space-y-5">
      <div className="ml-auto w-fit max-w-[85%] rounded-xl bg-raised px-4 py-2.5 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {turn.question}
      </div>

      <Roundtable turn={turn} />

      {turn.notices.length > 0 && (
        <ul className="space-y-1">
          {turn.notices.map((n) => (
            <li key={n} className="flex items-start gap-2 text-[15px] text-muted">
              <Info size={16} className="mt-1 shrink-0" /> {n}
            </li>
          ))}
        </ul>
      )}

      {answer?.text && (
        <section aria-label="Risposta finale">
          <Markdown text={answer.text} className="text-[17px]" />
          {answer.truncated && (
            <p className="mt-3 text-muted">
              La risposta ha raggiunto la lunghezza massima. Scrivi “continua” per avere il resto.
            </p>
          )}
          {answer.status === 'done' && <Footer turn={turn} answer={answer} showMetrics={showMetrics} />}
        </section>
      )}

      {turn.status !== 'running' && turn.error && (
        <div
          role="alert"
          className={cx(
            'flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border px-4 py-3',
            turn.status === 'stopped' ? 'border-line' : 'border-danger/40',
          )}
        >
          <p className="flex min-w-60 flex-1 items-start gap-2.5">
            <AlertTriangle
              size={18}
              className={cx('mt-0.5 shrink-0', turn.status === 'stopped' ? 'text-muted' : 'text-danger')}
            />
            {turn.error.message}
          </p>
          <div className="flex flex-wrap gap-2">
            {KEY_ERRORS.includes(turn.error.code) && <Button onClick={onSettings}>Apri impostazioni</Button>}
            {turn.error.code === 'model_unavailable' && <Button onClick={onConfig}>Cambia modello</Button>}
            {isLast && <Button onClick={onRetry}>Riprova</Button>}
          </div>
        </div>
      )}
    </article>
  );
});

const inputTokens = (u: Usage) => u.input + u.cacheRead + u.cacheWrite;

function Footer({ turn, answer, showMetrics }: { turn: Turn; answer: Step; showMetrics: boolean }) {
  const { copied, copy } = useCopy();
  const [detail, setDetail] = useState(false);
  const { usage, cost } = totals(turn);

  return (
    <footer className="mt-5 text-sm text-muted">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <span className="flex items-center gap-2">
          <Mark provider={answer.provider} size={15} /> Scritta da {PROVIDER_NAME[answer.provider]}
        </span>
        <button
          type="button"
          className="flex items-center gap-1.5 py-1.5 hover:text-text"
          onClick={() => copy(answer.text)}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copiata' : 'Copia risposta'}
        </button>
        {showMetrics && turn.ms !== undefined && (
          <button
            type="button"
            aria-expanded={detail}
            onClick={() => setDetail(!detail)}
            className="flex flex-wrap gap-x-4 py-1.5 tabular-nums underline decoration-line underline-offset-4 hover:text-text"
          >
            <span>{formatDuration(turn.ms)}</span>
            <span>{formatInt(inputTokens(usage) + usage.output)} token</span>
            <span>{turn.demo ? 'demo, nessun costo' : `circa ${formatCost(cost)}`}</span>
          </button>
        )}
      </div>

      {detail && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full max-w-2xl text-left tabular-nums">
            <thead className="text-faint">
              <tr className="[&>th]:py-1.5 [&>th]:pr-4 [&>th]:font-medium">
                <th>Fase</th>
                <th>Modello</th>
                <th className="text-right">Tempo</th>
                <th className="text-right">Ingresso</th>
                <th className="text-right">Uscita</th>
                <th className="text-right">Costo</th>
              </tr>
            </thead>
            <tbody>
              {turn.steps.map((s) => (
                <tr key={s.id} className="border-t border-line [&>td]:py-1.5 [&>td]:pr-4 [&>td]:whitespace-nowrap">
                  <td>{s.phase}</td>
                  <td>
                    {modelName(s.provider, s.servedBy ?? s.model)} ({EFFORT_LABEL[s.effort].toLowerCase()})
                  </td>
                  <td className="text-right">{s.ms === undefined ? '' : formatDuration(s.ms)}</td>
                  <td className="text-right">{s.usage ? formatInt(inputTokens(s.usage)) : ''}</td>
                  <td className="text-right">{s.usage ? formatInt(s.usage.output) : ''}</td>
                  <td className="text-right">{s.usage ? formatCost(s.cost ?? 0) : 'non riuscito'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-faint">
            {turn.demo
              ? 'In modalità demo i token sono simulati.'
              : 'Stima in base ai prezzi di listino. L’uscita comprende i token di ragionamento.'}
          </p>
        </div>
      )}
    </footer>
  );
}
