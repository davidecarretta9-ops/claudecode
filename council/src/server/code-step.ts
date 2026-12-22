import { applyCodeEvent, type CodeItem, type CodeTask } from '@/lib/code';
import type { Split } from '@/lib/split';
import type { Usage } from '@/lib/types';
import type { AgentCall } from './code-agents';

type Emit = AgentCall['emit'];

/**
 * Collega un intervento al lavoro: dà ai passaggi un numero che non si ripete (gli agenti
 * ricominciano a contare ogni volta) e ne tiene una copia, per sapere cosa ha scritto e fatto.
 */
export function recordStep(id: string, signal: AbortSignal, emit: Emit, onUsage: (usage: Usage, cost: number) => void) {
  let local: Pick<CodeTask, 'items'> = { items: [] };
  const relay: Emit = (ev) => {
    local = applyCodeEvent(local as CodeTask, ev);
    emit(ev);
  };
  return {
    emit: ((ev) => {
      if (signal.aborted) return;
      if (ev.type === 'item') relay({ type: 'item', item: { ...ev.item, id: `${id}/${ev.item.id}`, step: id } });
      else if (ev.type === 'delta') relay({ ...ev, id: `${id}/${ev.id}` });
      else if (ev.type === 'usage') onUsage(ev.usage, ev.cost);
      else emit(ev);
    }) as Emit,
    items: () => local.items,
    /** L'ultimo testo: è il risultato dell'intervento. */
    result: () => local.items.findLast((i): i is Extract<CodeItem, { kind: 'text' }> => i.kind === 'text' && !!i.text.trim()),
  };
}


/** Gli agenti a volte scrivono i percorsi per intero. */
export function inside(folder: string, split: Split | null): Split | undefined {
  if (!split) return undefined;
  const short = (f: string) => (f.startsWith(folder) && /[\\/]/.test(f[folder.length] ?? '/') ? f.slice(folder.length + 1) || '.' : f);
  return { ...split, parts: split.parts.map((p) => (p.files ? { ...p, files: p.files.map(short) } : p)) };
}
