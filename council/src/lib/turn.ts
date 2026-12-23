import type { Step, Turn, TurnEvent, Usage } from './types';

function patchStep(turn: Turn, id: string, fn: (s: Step) => Step): Turn {
  return { ...turn, steps: turn.steps.map((s) => (s.id === id ? fn(s) : s)) };
}

/**
 * Applica un evento allo stato di una domanda.
 * La stessa funzione gira sul server (per salvare) e nel browser (per mostrare),
 * così i due stati non possono divergere.
 */
export function applyEvent(turn: Turn, ev: TurnEvent): Turn {
  switch (ev.type) {
    case 'step_start':
      return { ...turn, steps: [...turn.steps, ev.step] };
    case 'delta':
      return patchStep(turn, ev.id, (s) => ({ ...s, text: s.text + ev.text }));
    case 'usage':
      return patchStep(turn, ev.id, (s) => ({ ...s, usage: ev.usage }));
    case 'step_done':
      return patchStep(turn, ev.id, (s) => ({ ...s, ...ev.patch, status: 'done' }));
    case 'step_error':
      return patchStep(turn, ev.id, (s) => ({ ...s, status: 'error', error: ev.error, ms: ev.ms, ...(ev.usage && { usage: ev.usage, cost: ev.cost }) }));
    case 'writer':
      return { ...turn, writer: ev.writer };
    case 'notice':
      return { ...turn, notices: [...turn.notices, ev.text] };
    case 'end':
      return {
        ...closeOpenSteps(turn),
        status: ev.status,
        error: ev.error,
        ms: ev.ms,
      };
  }
}

/** Nessun intervento deve restare "in corso" quando la domanda è chiusa. */
export function closeOpenSteps(turn: Turn): Turn {
  return {
    ...turn,
    steps: turn.steps.map((s) =>
      s.status === 'running'
        ? { ...s, status: 'error', error: { code: 'stopped', message: 'Intervento interrotto.' } }
        : s,
    ),
  };
}

/** L'ultima sintesi non fallita: è la risposta finale. */
export function finalStep(turn: Turn): Step | undefined {
  return turn.steps.findLast((s) => s.role === 'synthesis' && s.status !== 'error');
}

export function totals(turn: Turn): { usage: Usage; cost: number } {
  const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let cost = (turn.attachments ?? []).reduce((sum, a) => sum + (a.cost ?? 0), 0);
  for (const s of turn.steps) {
    if (!s.usage) continue;
    usage.input += s.usage.input;
    usage.cacheRead += s.usage.cacheRead;
    usage.cacheWrite += s.usage.cacheWrite;
    usage.output += s.usage.output;
    cost += s.cost ?? 0;
  }
  return { usage, cost };
}

/** Titolo della sessione ricavato dal primo messaggio. */
export function titleFrom(question: string): string {
  const line = question.replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim();
  if (line.length <= 60) return line || 'Nuova sessione';
  const cut = line.slice(0, 60);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > 30 ? space : 60)}…`;
}

const VERDICT = /\n*[*_`#\s]*VERDETTO\s*:\s*[*_`\s]*(NON\s+CONCORDO|CONCORDO)[*_`.\s]*$/i;

/** Legge e rimuove la riga "VERDETTO: …" in fondo a una revisione. Senza verdetto vale "non concordo". */
export function parseVerdict(text: string): { text: string; agrees: boolean } {
  const m = VERDICT.exec(text);
  if (!m) return { text, agrees: false };
  return { text: text.slice(0, m.index).trimEnd(), agrees: !/^non/i.test(m[1]) };
}
