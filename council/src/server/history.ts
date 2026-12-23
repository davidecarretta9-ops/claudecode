import type { SessionConfig } from '@/lib/types';

// Budget in caratteri per il solo testo passato. La richiesta corrente resta fuori.
export const HISTORY = { balanced: 48_000, extended: 400_000 } as const;

export interface ExchangeText {
  question: string;
  answer: string;
}

const lengthOf = (p: ExchangeText) => p.question.length + p.answer.length;
const marker = '\n[… testo precedente omesso …]\n';

/** Conserva anche la fine, utile per continuare un testo o leggere l'ultimo errore. */
export function excerpt(text: string, limit: number): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  if (limit <= marker.length) return text.slice(-limit);
  const half = Math.floor((limit - marker.length) / 2);
  return (text.slice(0, half) + marker + text.slice(half + marker.length - limit)).toWellFormed();
}

function fit<T extends ExchangeText>(p: T, budget: number): T {
  if (lengthOf(p) <= budget) return p;
  const question = excerpt(p.question, Math.max(Math.floor(budget / 2), budget - p.answer.length));
  return { ...p, question, answer: excerpt(p.answer, budget - question.length) };
}

/** Mantiene la sequenza recente e riserva spazio alla richiesta iniziale con i suoi vincoli. */
export function chatHistory<T extends ExchangeText>(all: T[], context: SessionConfig['context'] = 'balanced') {
  const max = HISTORY[context];
  const last = all.at(-1);
  if (!last || all.reduce((n, p) => n + lengthOf(p), 0) <= max) return { past: all, reduced: false };
  const room = max - lengthOf(last);
  const keepFirst = all.length > 1 && room >= 256 ? fit(all[0], Math.min(6000, room)) : null;
  const tail = [fit(last, max)];
  let left = max - lengthOf(tail[0]) - (keepFirst ? lengthOf(keepFirst) : 0);
  for (let i = all.length - 2; i > 0 && lengthOf(all[i]) <= left; i--) {
    left -= lengthOf(all[i]);
    tail.push(all[i]);
  }
  if (keepFirst) tail.push(keepFirst);
  return { past: tail.reverse(), reduced: true };
}
