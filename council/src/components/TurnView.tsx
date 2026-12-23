'use client';

import { AlertTriangle, Check, ChevronDown, Copy, Info } from 'lucide-react';
import { memo, useState } from 'react';
import { effortText, modelName, PROVIDER_NAME } from '@/lib/catalog';
import { formatCost, formatDuration, formatInt } from '@/lib/format';
import { finalStep, totals } from '@/lib/turn';
import type { ErrorCode, Step, Turn, Usage } from '@/lib/types';
import { Attachments } from './Attachments';
import { Markdown, useCopy } from './Markdown';
import { Roundtable } from './Roundtable';
import { Button, cx, Logo, Mark } from './ui';

const KEY_ERRORS: ErrorCode[] = ['invalid_key', 'missing_key', 'forbidden'];

export const TurnView = memo(function TurnView({
  turn,
  isLast,
  showMetrics,
  onRetry,
  onSettings,
  onConfig,
  onInspect,
}: {
  turn: Turn;
  isLast: boolean;
  showMetrics: boolean;
  onRetry: () => void;
  onSettings: () => void;
  onConfig: () => void;
  /** L'utente apre o chiude la tavola rotonda di persona. */
  onInspect: () => void;
}) {
  const answer = finalStep(turn);
  return (
    <article className="space-y-5">
      <div data-flow className="space-y-2.5">
        {turn.attachments && <Attachments list={turn.attachments} />}
        {turn.question && (
          <p className="pane ml-auto w-fit max-w-[85%] rounded-[24px] rounded-br-lg px-5 py-3 text-[17px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {turn.question}
          </p>
        )}
      </div>

      <Roundtable turn={turn} showMetrics={showMetrics} onInspect={onInspect} />

      {turn.notices.length > 0 && (
        <ul data-flow className="space-y-1 px-1">
          {turn.notices.map((n) => (
            <li key={n} className="flex items-start gap-2 text-[15px] text-muted">
              <Info size={16} className="mt-1 shrink-0" /> {n}
            </li>
          ))}
        </ul>
      )}

      {answer?.text && (
        <section
          data-flow
          aria-label="Risposta finale"
          className={cx('px-1 sm:px-2', answer.status === 'running' && 'animate-rise')}
        >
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
          data-flow
          className={cx(
            'pane flex flex-wrap items-center gap-x-4 gap-y-3 rounded-3xl py-3.5 pr-3.5 pl-5',
            turn.status !== 'stopped' && 'ring-1 ring-danger/45',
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
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex items-center gap-2">
          {answer.joined ? <Logo size={15} /> : <Mark provider={answer.provider} size={15} />}
          {answer.joined ? 'Scritta insieme, una parte a testa' : `Scritta da ${PROVIDER_NAME[answer.provider]}`}
        </span>
        <button
          type="button"
          className="press chip flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-medium text-text"
          onClick={() => copy(answer.text)}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copiata' : 'Copia risposta'}
        </button>
        {showMetrics && turn.ms !== undefined && (
          <button
            type="button"
            aria-expanded={detail}
            onClick={() => setDetail(!detail)}
            className="press flex flex-wrap gap-x-4 rounded-full px-3 py-1.5 tabular-nums hover:text-text"
          >
            <span>{formatDuration(turn.ms)}</span>
            <span>{formatInt(inputTokens(usage) + usage.output)} token</span>
            <span>{turn.demo ? 'demo, nessun costo' : turn.plan ? 'con gli abbonamenti' : `circa ${formatCost(cost)}`}</span>
            <ChevronDown
              size={15}
              className={cx('my-auto transition-[rotate] duration-500 ease-spring', detail && 'rotate-180')}
            />
          </button>
        )}
      </div>

      {detail && (
        <div className="mt-3 animate-rise overflow-x-auto">
          <table className="w-full max-w-2xl text-left tabular-nums">
            <thead className="text-faint">
              <tr className="[&>th]:py-1.5 [&>th]:pr-4 [&>th]:font-medium">
                <th>Fase</th>
                <th>Modello</th>
                <th className="text-right">Tempo</th>
                <th className="text-right">Ingresso</th>
                <th className="text-right">Uscita</th>
                {!turn.plan && <th className="text-right">Costo</th>}
              </tr>
            </thead>
            <tbody>
              {turn.steps.map((s) => (
                <tr key={s.id} className="border-t border-line [&>td]:py-1.5 [&>td]:pr-4 [&>td]:whitespace-nowrap">
                  <td>{s.phase}</td>
                  <td>
                    {modelName(s.provider, s.servedBy ?? s.model)} ({effortText(s.effort)})
                  </td>
                  <td className="text-right">{s.ms === undefined ? '' : formatDuration(s.ms)}</td>
                  <td className="text-right">{s.usage ? formatInt(inputTokens(s.usage)) : turn.plan && !s.joined ? 'non riuscito' : ''}</td>
                  <td className="text-right">{s.usage ? formatInt(s.usage.output) : ''}</td>
                  {!turn.plan && <td className="text-right">{s.usage ? formatCost(s.cost ?? 0) : s.joined ? '' : 'non riuscito'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-faint">
            {turn.demo
              ? 'In modalità demo i token sono simulati.'
              : turn.plan
                ? 'Compresi negli abbonamenti ChatGPT e Claude. L’uscita comprende i token di ragionamento.'
                : 'Stima in base ai prezzi di listino. L’uscita comprende i token di ragionamento.'}
          </p>
        </div>
      )}
    </footer>
  );
}
