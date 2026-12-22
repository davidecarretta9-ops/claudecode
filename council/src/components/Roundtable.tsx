'use client';

import { AlertTriangle, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { effortText, modelName, PROVIDER_NAME } from '@/lib/catalog';
import { formatDuration } from '@/lib/format';
import { withoutSplit } from '@/lib/split';
import { finalStep } from '@/lib/turn';
import type { Provider, Step, StepRole, Turn } from '@/lib/types';
import { Markdown } from './Markdown';
import { Flow } from './motion';
import { PartList } from './PartList';
import { cx, Logo, Mark } from './ui';

const ROLE_TITLE: Record<StepRole, string> = {
  analysis: 'Proposta',
  criteria: 'Criteri di verifica',
  critique: 'Critica',
  review: 'Verifica',
  revision: 'Proposta corretta',
  synthesis: 'Risposta finale',
  split: 'Piano comune',
  agree: 'Parere sul piano',
  part: 'La sua parte',
  check: 'Controllo',
};

const DISCUSSION = {
  titles: ['Analisi indipendente', 'Confronto', 'Sintesi'],
  status: ['I modelli analizzano la domanda', 'I modelli si confrontano', 'Preparazione della risposta finale'],
};
const DIVIDED = {
  titles: ['Piano comune', 'Lavoro diviso', 'Sintesi'],
  status: ['I modelli decidono come rispondere', 'Rispondono e si controllano', 'Le parti diventano una risposta sola'],
};

/** Interventi in cui un modello risponde all'altro con un verdetto. */
const VERDICT: Partial<Record<StepRole, [yes: string, no: string]>> = {
  review: ['Concorda con la proposta', 'Non concorda, servono correzioni'],
  agree: ['Il piano va bene', 'Chiede di cambiare il piano'],
};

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
 * a meno che l'utente non l'abbia aperta o chiusa di persona (`onInspect`).
 */
export function Roundtable({ turn, onInspect }: { turn: Turn; onInspect: () => void }) {
  const root = useRef<HTMLElement>(null);
  const [choice, setChoice] = useState<boolean | null>(null);
  const running = turn.status === 'running';
  const answering = !!finalStep(turn)?.text;
  const open = choice ?? !answering;
  const now = useNow(running);

  // Ha risposto uno solo: non c'è nessuna discussione da mostrare.
  if (!running && turn.steps.length === 1 && turn.steps[0].role === 'synthesis') return null;

  const words = turn.config.mode === 'split' ? DIVIDED : DISCUSSION;
  const phase = turn.steps.at(-1)?.phase ?? 1;
  const elapsed = formatDuration(turn.ms ?? now - turn.createdAt);
  const status = running
    ? answering
      ? 'Discussione conclusa, risposta in arrivo'
      : words.status[phase - 1]
    : turn.status === 'done'
      ? `Discussione conclusa in ${elapsed}`
      : turn.status === 'stopped'
        ? 'Discussione interrotta'
        : 'Discussione non completata';

  return (
    <Flow watch={open} root={root} pin={choice === null}>
      <section ref={root} data-flow className="pane rounded-[26px]" aria-label="Tavola rotonda">
        <h3>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => {
              onInspect();
              setChoice(!open);
            }}
            className="press flex min-h-14 w-full items-center gap-3.5 rounded-[26px] px-5 py-3 text-left"
          >
            <Logo size={22} working={running} />
            <span className="min-w-0 flex-1">
              <span className="font-semibold">Tavola rotonda</span>
              <span className="block text-sm text-muted sm:ml-3 sm:inline" aria-live="polite">
                {status}
              </span>
            </span>
            {running && <span className="text-sm text-faint tabular-nums">{elapsed}</span>}
            <ChevronDown
              size={18}
              className={cx('shrink-0 text-muted transition-[rotate] duration-500 ease-spring', open && 'rotate-180')}
            />
          </button>
        </h3>

        {/* L'altezza cambia di colpo; a rendere fluido il passaggio è `Flow`, che muove ciò che sta sotto. */}
        <div
          inert={!open}
          className={cx(
            'transition-[opacity,translate] duration-500 ease-spring',
            open ? 'opacity-100' : 'h-0 -translate-y-2 overflow-hidden opacity-0',
          )}
        >
          <div className="space-y-7 px-3.5 pt-2 pb-5 sm:px-5">
            {([1, 2, 3] as const).map((n) => (
              <Phase key={n} n={n} title={words.titles[n - 1]} turn={turn} now={now} />
            ))}
          </div>
        </div>
      </section>
    </Flow>
  );
}

function Phase({ n, title, turn, now }: { n: 1 | 2 | 3; title: string; turn: Turn; now: number }) {
  let steps = turn.steps.filter((s) => s.phase === n);
  if (!steps.length && turn.status !== 'running') return null;
  // A turni ogni intervento ha la sua riga; in parallelo stanno affiancati, con l'eventuale controllo sotto.
  const byTurns = steps.some((s) => s.role in VERDICT || s.role === 'split');
  const place = (s: Step) => (s.role === 'check' ? 2 : 0) + (s.provider === 'openai' ? 0 : 1);
  if (!byTurns) steps = steps.toSorted((a, b) => place(a) - place(b));

  return (
    <div className={cx('transition-opacity duration-700', !steps.length && 'opacity-75')}>
      <h4 className="mb-2.5 flex flex-wrap items-baseline gap-x-2 text-[15px]">
        <span className="font-semibold">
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
              className={cx(
                TINT[s.provider],
                s.provider === 'openai' ? 'md:col-start-1' : 'md:col-start-2',
                turn.status === 'running' && 'animate-rise',
              )}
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
        {modelName(step.provider, step.servedBy ?? step.model).replace(/^Claude /, '')}, {effortText(step.effort)}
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

/** Vetro appena colorato con la luce di chi parla. */
const TINT: Record<Provider, string> = {
  openai: 'bg-linear-160 from-gpt/14 to-white/4 to-55% ring-gpt/22',
  anthropic: 'bg-linear-200 from-claude/14 to-white/4 to-55% ring-claude/22',
};

const COLLAPSED = 260;

function Panel({ step, now, className, row }: { step: Step; now: number; className?: string; row?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  const verdict = VERDICT[step.role];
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
      className={cx('flex min-w-0 flex-col rounded-[20px] p-4 ring-1 ring-inset', className)}
      style={row ? { gridRow: row } : undefined}
    >
      <header className="flex items-start justify-between gap-3">
        <Speaker step={step} />
        {step.status !== 'error' && <StepState step={step} now={now} />}
      </header>
      <p className="mt-2 text-sm font-medium text-muted">{ROLE_TITLE[step.role]}</p>
      {step.role === 'part' && step.split && <PartList split={step.split} className="mt-1 font-medium" />}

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
          <Markdown text={verdict || step.role === 'check' ? step.text.replace(/\n+[*_`]*VERDETTO.*$/i, '') : step.role === 'split' ? withoutSplit(step.text) : step.text} />
        </div>
      ) : (
        step.status === 'running' && <Waiting />
      )}

      {step.status !== 'running' && overflows && (
        <button
          type="button"
          className="press chip mt-3 self-start rounded-full px-3.5 py-1.5 text-sm font-medium"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Riduci' : 'Leggi tutto'}
        </button>
      )}
      {step.truncated && <p className="mt-2 text-sm text-muted">Testo troncato: ha raggiunto la lunghezza massima.</p>}
      {step.role === 'split' && step.split && <PartList split={step.split} names={PROVIDER_NAME} className="mt-3 border-t border-line pt-3" />}
      {verdict && step.status === 'done' && (
        <p className="mt-3 flex items-center gap-2 border-t border-line pt-2.5 text-[15px] font-medium">
          {step.agrees ? <Check size={16} /> : <RotateCcw size={16} />}
          {verdict[step.agrees ? 0 : 1]}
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
          className={cx('h-2.5 animate-think rounded-full bg-white/18', w)}
          style={{ animationDelay: `${i * 200}ms` }}
        />
      ))}
    </div>
  );
}
