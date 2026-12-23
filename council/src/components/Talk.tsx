'use client';

import { AlertTriangle, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Provider } from '@/lib/types';
import { Flow } from './motion';
import { cx, Logo, Mark } from './ui';

// ChatGPT e Claude che si scrivono, come in una chat. Serve in Chat, in Code e nei bot.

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
 * La tavola rotonda: il riquadro che contiene la conversazione.
 * Si apre e si chiude da sola (`auto`), finché l'utente non lo fa di persona (`onInspect`).
 */
export function Table({
  status,
  elapsed,
  running,
  auto,
  onInspect,
  foot,
  children,
}: {
  status: string;
  /** Tempo trascorso, mostrato mentre lavorano. */
  elapsed: string;
  running: boolean;
  auto: boolean;
  onInspect: () => void;
  /** Sotto i messaggi. */
  foot?: ReactNode;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? auto;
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
          <ol className="space-y-4 px-3 pt-1.5 pb-5 sm:px-5">{children}</ol>
          {foot}
        </div>
      </section>
    </Flow>
  );
}

/** Vetro appena colorato con la luce di chi parla. */
const TINT: Record<Provider, string> = {
  openai: 'rounded-bl-md bg-gpt/14 ring-gpt/22',
  anthropic: 'rounded-br-md bg-claude/14 ring-claude/22',
};

/** Un messaggio: ChatGPT sempre a sinistra, Claude sempre a destra. */
export function Message({
  provider,
  name,
  about,
  at,
  live,
  typing,
  quote,
  verdict,
  error,
  spent,
  children,
}: {
  provider: Provider;
  name: string;
  /** Di cosa parla, in due parole. */
  about?: string;
  /** Quando è arrivato. */
  at?: number;
  /** È appena arrivato o sta arrivando: entra con un'animazione. */
  live?: boolean;
  /** Sta scrivendo, ma non c'è ancora nulla da leggere. */
  typing?: boolean;
  /** Il messaggio a cui risponde, se non è quello appena sopra. */
  quote?: { provider: Provider; name: string; text: string };
  verdict?: { agrees: boolean; text: string };
  error?: string;
  /** Quanto è costato, accanto all'ora. */
  spent?: ReactNode;
  children?: ReactNode;
}) {
  const right = provider === 'anthropic';
  return (
    <li className={cx('flex flex-col', right ? 'items-end' : 'items-start', live && 'animate-rise')}>
      <p className="mb-1 flex max-w-full items-center gap-2 px-2 text-sm sm:px-12.5">
        <Mark provider={provider} size={12} working={typing} className="sm:hidden" />
        <span className="font-semibold whitespace-nowrap">{name}</span>
        {about && <span className="truncate text-muted">{about}</span>}
      </p>
      <div className={cx('flex max-w-[92%] items-end gap-2.5 sm:max-w-[84%]', right && 'flex-row-reverse')}>
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/8 ring-1 ring-line ring-inset max-sm:hidden">
          <Mark provider={provider} size={16} working={typing} />
        </span>
        <div className={cx('min-w-0 rounded-[20px] px-4 py-2.5 text-[15px] ring-1 ring-inset [--color-danger:#ffc2bd]', TINT[provider])}>
          {quote && (
            <p className="mb-2 flex items-center gap-2 rounded-xl bg-black/25 px-3 py-1.5 text-sm text-muted">
              <Mark provider={quote.provider} size={12} />
              <span className="sr-only">In risposta a {quote.name}:</span>
              <span className="truncate">{plain(quote.text)}</span>
            </p>
          )}
          {children}
          {typing && <Dots name={name} />}
          {error && (
            <p className="flex items-start gap-1.5 text-danger">
              <AlertTriangle size={15} className="mt-1 shrink-0" /> {error}
            </p>
          )}
        </div>
      </div>
      {(verdict || at || spent) && (
        <p className={cx('mt-1.5 flex max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 px-2 text-sm text-faint sm:px-12.5', right && 'flex-row-reverse')}>
          {verdict && (
            <span className="chip flex items-center gap-1.5 rounded-full px-3 py-1 font-medium text-text">
              {verdict.agrees ? <Check size={14} /> : <RotateCcw size={14} />} {verdict.text}
            </span>
          )}
          {at && <time dateTime={new Date(at).toISOString()}>{clock(at)}</time>}
          {spent}
        </p>
      )}
    </li>
  );
}

/** Una riga al centro: qualcosa che è successo, non un messaggio. */
export function Happened({ provider, working, spent, children }: { provider: Provider; working?: boolean; spent?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center justify-center gap-2 px-2 py-1 text-center text-sm text-muted">
      <Mark provider={provider} size={13} working={working} />
      <span>
        {children}
        {spent && <span className="block">{spent}</span>}
      </span>
    </li>
  );
}

function Dots({ name }: { name: string }) {
  return (
    <span className="flex h-6 items-center gap-1.5">
      <span className="sr-only">{name} sta scrivendo</span>
      {[0, 1, 2].map((i) => (
        <span key={i} aria-hidden className="size-2 animate-think rounded-full bg-white/70" style={{ animationDelay: `${i * 220}ms` }} />
      ))}
    </span>
  );
}

const COLLAPSED = 240;

/** Un testo lungo si accorcia. Mentre arriva si seguono le ultime righe, poi si torna all'inizio. */
export function Clamp({ running, onOpen, children }: { running: boolean; onOpen?: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      setOverflows(el.scrollHeight > COLLAPSED + 1);
      if (!expanded) el.scrollTop = running ? el.scrollHeight : 0;
    };
    // Si osserva il contenuto: viene disegnato poco dopo l'arrivo del testo.
    const observer = new ResizeObserver(measure);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [running, expanded]);

  return (
    <>
      <div
        ref={box}
        className={cx(
          !expanded && 'overflow-hidden',
          !expanded && overflows && !running && '[mask-image:linear-gradient(#000_75%,transparent)]',
        )}
        style={expanded ? undefined : { maxHeight: COLLAPSED }}
      >
        <div>{children}</div>
      </div>
      {!running && overflows && (
        <button
          type="button"
          aria-expanded={expanded}
          className="press chip my-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium"
          onClick={() => {
            onOpen?.();
            setExpanded(!expanded);
          }}
        >
          {expanded ? 'Riduci' : 'Leggi tutto'}
        </button>
      )}
    </>
  );
}

const clock = (t: number) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
/** La prima parte del testo senza i segni della formattazione. */
const plain = (s: string) => s.slice(0, 300).replace(/[*_`#>|]+/g, '').replace(/\s+/g, ' ').trim();
