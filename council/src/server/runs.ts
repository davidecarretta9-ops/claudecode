import { applyEvent } from '@/lib/turn';
import type { Behind } from '@/lib/tokens';
import type { Turn, TurnEvent } from '@/lib/types';
import { deliberate } from './council';
import { saveTurn, updateChat } from './db';
import type { Part } from './files';
import type { Caller, Exchange } from './providers';

// Le discussioni durano anche diversi minuti. Girano sul server, slegate dalla
// connessione: se chiudi la pagina continuano, e quando torni le ritrovi.

interface Run {
  turn: Turn;
  abort: AbortController;
  listeners: Set<(ev: TurnEvent) => void>;
}

const g = globalThis as unknown as { __councilRuns?: Map<string, Run> };
const runs = (g.__councilRuns ??= new Map());

export const liveTurn = (id: string): Turn | undefined => runs.get(id)?.turn;

export function startRun(turn: Turn, history: Exchange[], parts: Part[] | undefined, call: Caller, behind?: Behind | null) {
  const run: Run = { turn, abort: new AbortController(), listeners: new Set() };
  runs.set(turn.id, run);
  saveTurn(turn);

  const emit = (ev: TurnEvent) => {
    run.turn = applyEvent(run.turn, ev);
    // I singoli frammenti di testo restano in memoria: su disco si salva a ogni passaggio concluso.
    if (ev.type !== 'delta') saveTurn(run.turn);
    if (ev.type === 'end') {
      updateChat(turn.chatId, { touch: true });
      runs.delete(turn.id);
    }
    for (const listener of run.listeners) listener(ev);
  };
  void deliberate({ turn, history, parts, behind, call, emit, signal: run.abort.signal });
}

/** Ferma una discussione. Restituisce false se era già finita. */
export function stopRun(id: string): boolean {
  const run = runs.get(id);
  run?.abort.abort();
  return !!run;
}

/** Restituisce lo stato attuale e avvisa a ogni evento successivo. */
export function follow(id: string, listener: (ev: TurnEvent) => void): { turn: Turn; unfollow: () => void } | null {
  const run = runs.get(id);
  if (!run) return null;
  run.listeners.add(listener);
  return { turn: run.turn, unfollow: () => run.listeners.delete(listener) };
}
