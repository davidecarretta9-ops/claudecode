'use client';

import { AlertTriangle, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EFFORT_LABEL, modelName, PROVIDER_NAME } from '@/lib/catalog';
import { formatDuration } from '@/lib/format';
import { finalStep } from '@/lib/turn';
import type { Step, StepRole, Turn } from '@/lib/types';
import { Markdown } from './Markdown';
import { cx, Logo, Mark } from './ui';

const ROLE_TITLE: Record<StepRole, string> = {
  analysis: 'Proposta',
  criteria: 'Criteri di verifica',
  critique: 'Critica',
  review: 'Verifica',
  revision: 'Proposta corretta',
  synthesis: 'Risposta finale',
};

const PHASES = [
  { n: 1, title: 'Analisi indipendente' },
  { n: 2, title: 'Confronto' },
  { n: 3, title: 'Sintesi' },
] as const;

/** Orologio che avanza solo mentre serve. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/**
 * La tavola rotonda: ChatGPT sempre a sinistra, Claude sempre a destra.
 * È aperta mentre i modelli discutono e si chiude quando arriva la risposta finale,
 * a meno che l'utente non l'abbia aperta o chiusa di persona.
 */
export function Roundtable({ turn }: { turn: Turn }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const running = turn.status === 'running';
  const answering = !!finalStep(turn)?.text;
  const open = choice ?? !answering;
  const now = useNow(running);

  const phase = turn.steps.at(-1)?.phase ?? 1;
  const elapsed = formatDuration(turn.ms ?? now - turn.createdAt);
  const status = running
    ? answering
      ? 'Discussione conclusa, risposta in arrivo'
      : ['I modelli analizzano la domanda', 'I modelli si confrontano', 'Preparazione della risposta finale'][phase - 1]
    : turn.status === 'done'
      ? `Discussione conclusa in ${elapsed}`
      : turn.status === 'stopped'
        ? 'Discussione interrotta'
        : 'Discussione non completata';

  return (
    <section className="rounded-xl border border-line" aria-label="Tavola rotonda">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setChoice(!open)}
          className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left hover:bg-raised"
        >
          <Logo size={20} working={running} />
          <span className="min-w-0 flex-1">
            <span className="font-semibold">Tavola rotonda</span>
            <span className="block text-sm text-muted sm:ml-3 sm:inline" aria-live="polite">
              {status}
            </span>
          </span>
          {running && <span className="text-sm text-faint tabular-nums">{elapsed}</span>}
          <ChevronDown size={18} className={cx('shrink-0 text-muted transition-transform', open && 'rotate-180')} />
        </button>
      </h3>

      <div
        className={cx('grid transition-[grid-template-rows] duration-300', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}
      >
        {/* `inert` toglie dal percorso della tastiera ciò che è chiuso. */}
        <div className="min-h-0 overflow-hidden" inert={!open}>
          <div className="space-y-6 px-4 pt-2 pb-5">
            {PHASES.map((p) => (
              <Phase key={p.n} n={p.n} title={p.title} turn={turn} now={now} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function Phase({ n, title, turn, now }: { n: 1 | 2 | 3; title: string; turn: Turn; now: number }) {
  let steps = turn.steps.filter((s) => s.phase === n);
  if (!steps.length && turn.status !== 'running') return null;
  // A turni (avvocato del diavolo) ogni intervento ha la sua riga; in parallelo stanno affiancati.
  const byTurns = n === 2 && steps.some((s) => s.role === 'review');
  if (!byTurns) steps = steps.toSorted((a, b) => (a.provider === b.provider ? 0 : a.provider === 'openai' ? -1 : 1));

  return (
    <div className={cx(!steps.length && 'opacity-45')}>
      <h4 className="mb-2 flex items-baseline gap-2 text-[15px]">
        <span className="font-medium">
          {n}. {title}
        </span>
        {n === 3 && turn.writer && (
          <span className="text-sm text-muted">
            scrive {PROVIDER_NAME[turn.writer.provider]}, {turn.writer.reason}
          </span>
        )}
      </h4>
      {n === 3 ? (
        <ul className="space-y-1.5">
          {steps.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px]">
              <Speaker step={s} />
              <StepState step={s} now={now} />
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 md:gap-4">
          {steps.map((s, i) => (
            <Panel
              key={s.id}
              step={s}
              now={now}
              className={s.provider === 'openai' ? 'md:col-start-1' : 'md:col-start-2'}
              row={byTurns ? i + 1 : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Speaker({ step }: { step: Step }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Mark provider={step.provider} working={step.status === 'running'} size={18} />
      <span className="font-semibold">{PROVIDER_NAME[step.provider]}</span>
      <span className="truncate text-sm text-muted">
        {modelName(step.provider, step.servedBy ?? step.model).replace(/^Claude /, '')}, sforzo{' '}
        {EFFORT_LABEL[step.effort].toLowerCase()}
      </span>
    </span>
  );
}

function StepState({ step, now }: { step: Step; now: number }) {
  if (step.status === 'error') {
    return (
      <span className="flex items-start gap-1.5 text-sm text-danger">
        <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {step.error?.message}
      </span>
    );
  }
  const time = formatDuration(step.ms ?? now - step.startedAt);
  return (
    <span className="text-sm whitespace-nowrap text-faint tabular-nums">
      {step.status === 'done' ? time : `${step.text ? 'Scrive' : 'Ragiona'}, ${time}`}
    </span>
  );
}

const COLLAPSED = 260;

function Panel({ step, now, className, row }: { step: Step; now: number; className?: string; row?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  const hasText = !!step.text;
  const running = step.status === 'running';
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      setOverflows(el.scrollHeight > COLLAPSED);
      // Mentre il modello scrive si seguono le ultime righe, poi si torna all'inizio.
      if (!expanded) el.scrollTop = running ? el.scrollHeight : 0;
    };
    // Si osserva il contenuto: viene disegnato poco dopo l'arrivo del testo.
    const observer = new ResizeObserver(measure);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [hasText, running, expanded]);

  return (
    <article
      className={cx('flex min-w-0 flex-col rounded-lg bg-raised p-3.5', className)}
      style={row ? { gridRow: row } : undefined}
    >
      <header className="flex items-start justify-between gap-3">
        <Speaker step={step} />
        {step.status !== 'error' && <StepState step={step} now={now} />}
      </header>
      <p className="mt-2 text-sm font-medium text-muted">{ROLE_TITLE[step.role]}</p>

      {step.status === 'error' && (
        <div className="mt-2">
          <StepState step={step} now={now} />
        </div>
      )}
      {step.text ? (
        <div
          ref={box}
          className={cx(
            'mt-1.5 text-[15px]',
            !expanded && 'overflow-hidden',
            !expanded && overflows && step.status !== 'running' && '[mask-image:linear-gradient(#000_75%,transparent)]',
          )}
          style={expanded ? undefined : { maxHeight: COLLAPSED }}
        >
          <Markdown text={step.role === 'review' ? step.text.replace(/\n+[*_`]*VERDETTO.*$/i, '') : step.text} />
        </div>
      ) : (
        step.status === 'running' && <Waiting />
      )}

      {step.status !== 'running' && overflows && (
        <button
          type="button"
          className="mt-2 self-start rounded text-sm text-muted underline underline-offset-4 hover:text-text"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Riduci' : 'Leggi tutto'}
        </button>
      )}
      {step.truncated && (
        <p className="mt-2 text-sm text-muted">Testo troncato: ha raggiunto la lunghezza massima.</p>
      )}
      {step.role === 'review' && step.status === 'done' && (
        <p className="mt-3 flex items-center gap-2 border-t border-line pt-2.5 text-[15px] font-medium">
          {step.agrees ? <Check size={16} /> : <RotateCcw size={16} />}
          {step.agrees ? 'Concorda con la proposta' : 'Non concorda, servono correzioni'}
        </p>
      )}
    </article>
  );
}

function Waiting() {
  return (
    <div className="mt-3 space-y-2.5" aria-hidden>
      {['w-11/12', 'w-4/5', 'w-3/5'].map((w, i) => (
        <div
          key={w}
          className={cx('h-2.5 animate-think rounded bg-line', w)}
          style={{ animationDelay: `${i * 200}ms` }}
        />
      ))}
    </div>
  );
}
