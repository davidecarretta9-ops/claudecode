import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '@/lib/catalog';
import { applyEvent, finalStep } from '@/lib/turn';
import type { ErrorCode, Provider, SessionConfig, StepRole, Turn, TurnEvent } from '@/lib/types';
import { deliberate } from '@/server/council';
import { CouncilError } from '@/server/errors';
import type { CallRequest, Caller } from '@/server/providers';

const usage = { input: 1000, cacheRead: 0, cacheWrite: 0, output: 1000 };

type Reply = string | ErrorCode[] | 'hang';

/** Finto modello: decide la risposta in base a chi parla e in che ruolo. Un array è un errore. */
async function run(
  config: Partial<SessionConfig>,
  reply: (p: Provider, role: StepRole) => Reply = (p, role) => `${p}:${role}`,
  signal = new AbortController().signal,
  history: CallRequest['history'] = [],
) {
  const calls: CallRequest[] = [];
  const events: TurnEvent[] = [];
  const call: Caller = async (req) => {
    calls.push(req);
    req.onUsage?.({ input: 3, cacheRead: 0, cacheWrite: 0, output: 1 });
    const r = reply(req.provider, req.role);
    if (r === 'hang') await new Promise((_, no) => req.signal.addEventListener('abort', () => no(new Error('abort'))));
    if (Array.isArray(r)) throw new CouncilError({ code: r[0], message: `Errore ${r[0]}.`, provider: req.provider });
    req.onText(r as string);
    return { text: r as string, usage, truncated: false };
  };
  let turn: Turn = {
    id: 't',
    chatId: 'c',
    question: 'Come miglioro questo codice?',
    config: { ...DEFAULT_CONFIG, mode: 'debate', ...config },
    demo: false,
    status: 'running',
    steps: [],
    notices: [],
    createdAt: 0,
  };
  await deliberate({
    turn,
    history,
    call,
    signal,
    emit: (ev) => {
      events.push(ev);
      turn = applyEvent(turn, ev);
    },
  });
  return { turn, calls, events, order: calls.map((c) => `${c.provider}:${c.role}`) };
}

describe('dibattito e sintesi', () => {
  it('ogni intervento dice quanti token usa, anche mentre lavora e se non riesce', async () => {
    const { turn, events, calls } = await run({ writer: 'openai' }, (p, r) => (p === 'openai' && r === 'synthesis' ? ['timeout'] : 'testo'));
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(calls.length);
    expect(turn.steps.find((s) => s.status === 'error')!.usage).toMatchObject({ input: 3 });
    expect(turn.steps[0].usage).toEqual(usage);
    // Ciò che ha scritto l'altro, non la domanda.
    expect(turn.steps[2].talk).toBe(Math.round(calls[2].question.length / 4));
  });

  it('esegue analisi, critica incrociata e sintesi di chi è stato scelto', async () => {
    const { turn, calls, order } = await run({ writer: 'openai' });
    expect(order).toEqual([
      'openai:analysis',
      'anthropic:analysis',
      'openai:critique',
      'anthropic:critique',
      'openai:synthesis',
    ]);
    expect(turn.status).toBe('done');
    expect(finalStep(turn)?.text).toBe('openai:synthesis');
    // La prima volta ricevono solo le parole dell'utente.
    expect(calls.slice(0, 2).map((c) => [c.question, c.instruction, c.history])).toEqual(Array(2).fill(['Come miglioro questo codice?', '', []]));
    // Poi la conversazione continua: ognuno ritrova la sua risposta e legge quella dell'altro.
    expect(calls[2].history).toMatchObject([{ question: 'Come miglioro questo codice?', answer: 'openai:analysis' }]);
    expect(calls[2].question).toBe('Claude ha risposto così:\n\nanthropic:analysis\n\nCosa ne pensi?');
    expect(calls[4].history.map((h) => h.answer)).toEqual(['openai:analysis', 'openai:critique']);
    expect(calls[4].question).toBe('Claude della tua risposta dice:\n\nanthropic:critique\n\nScrivi la risposta finale.');
  });

  it('passa a ogni modello il suo livello di sforzo', async () => {
    const { calls } = await run({ openaiEffort: 'low', anthropicEffort: 'medium' });
    for (const c of calls) expect(c.effort).toBe(c.provider === 'openai' ? 'low' : 'medium');
  });

  it('se un modello va in timeout prosegue con l’altro e lo dichiara', async () => {
    const { turn, order } = await run({ writer: 'openai' }, (p, r) => (p === 'openai' ? ['timeout'] : `${p}:${r}`));
    expect(turn.status).toBe('done');
    expect(order).toHaveLength(2);
    expect(finalStep(turn)).toMatchObject({ provider: 'anthropic', text: 'anthropic:analysis' });
    expect(turn.notices.join()).toContain('Errore timeout. Questa risposta è solo di Claude.');
  });

  it('con una chiave non valida si ferma subito e interrompe l’altro modello', async () => {
    const { turn, order } = await run({}, (p) => (p === 'openai' ? ['invalid_key'] : 'hang'));
    expect(order).toHaveLength(2);
    expect(turn.status).toBe('error');
    expect(turn.error?.code).toBe('invalid_key');
    expect(turn.steps.every((s) => s.status === 'error')).toBe(true);
  });

  it('se entrambi falliscono segnala l’errore', async () => {
    const { turn } = await run({}, () => ['overloaded']);
    expect(turn.status).toBe('error');
    expect(turn.error?.code).toBe('overloaded');
  });

  it('se chi redige fallisce, scrive l’altro', async () => {
    const { turn } = await run({ writer: 'openai' }, (p, r) =>
      p === 'openai' && r === 'synthesis' ? ['no_credit'] : `${p}:${r}`,
    );
    expect(turn.status).toBe('done');
    expect(finalStep(turn)?.provider).toBe('anthropic');
  });

  it('si interrompe quando lo chiede l’utente e non lascia passi in corso', async () => {
    const abort = new AbortController();
    const done = run({}, () => 'hang', abort.signal);
    abort.abort();
    const { turn, events } = await done;
    expect(turn.status).toBe('stopped');
    expect(turn.steps.some((s) => s.status === 'running')).toBe(false);
    expect(events.at(-1)?.type).toBe('end');
  });

  it('calcola il costo dai token', async () => {
    const { turn } = await run({ openaiModel: 'gpt-6.2-sol' });
    // 1000 token in ingresso a 2 $/M e 1000 in uscita a 10 $/M
    expect(turn.steps[0].cost).toBeCloseTo(0.012);
  });
});

describe('avvocato del diavolo', () => {
  const devil = { mode: 'devil', writer: 'anthropic' } as const;

  it('uno risponde, l’altro cerca cosa non va, il primo conclude', async () => {
    const { order, calls } = await run(devil);
    expect(order).toEqual(['anthropic:analysis', 'openai:review', 'anthropic:synthesis']);
    expect(calls[1]).toMatchObject({ question: 'Come miglioro questo codice?', instruction: 'Claude ha risposto così:\n\nanthropic:analysis\n\nCosa c’è di sbagliato?' });
    expect(calls[2].history.at(-1)).toMatchObject({ answer: 'anthropic:analysis' });
    expect(calls[2].question).toContain('openai:review');
  });

  it('se uno dei due non risponde vale la risposta dell’altro', async () => {
    for (const [out, by] of [['anthropic', 'openai'], ['openai', 'anthropic']] as const) {
      const { turn } = await run(devil, (p, r) => (p === out ? ['timeout'] : `${p}:${r}`));
      expect(turn.status).toBe('done');
      expect(finalStep(turn)).toMatchObject({ provider: by, text: `${by}:analysis` });
    }
    expect((await run(devil, () => ['timeout'])).turn.status).toBe('error');
  });
});

describe('Claude pensa, ChatGPT fa', () => {
  const mode = { mode: 'split', openaiEffort: 'max', anthropicEffort: 'high', anthropicModel: 'claude-opus-5-6' } as const;
  const FLOW = ['anthropic:split', 'openai:synthesis'];

  it('Claude dà le indicazioni, ChatGPT lavora e risponde', async () => {
    const past = Array.from({ length: 6 }, (_, i) => ({ question: `d${i}`, answer: `r${i}` }));
    const { turn, calls, order } = await run(mode, undefined, undefined, past);
    expect(order).toEqual(FLOW);
    expect(turn).toMatchObject({ status: 'done', notices: [] });
    expect(finalStep(turn)).toMatchObject({ text: 'openai:synthesis', provider: 'openai' });
    // Stesso sforzo scelto dall'utente e conversazione intera per tutti e due.
    expect(calls.map((c) => [c.model, c.effort, c.history.length])).toEqual([['claude-opus-5-6', 'high', 6], ['gpt-6.2-sol', 'max', 6]]);
    expect(calls[0].instruction).toBe('Decidi come procedere: il lavoro lo fa ChatGPT.');
    expect(calls[1].instruction).toBe('Claude propone di procedere così:\n\nanthropic:split');
    expect(calls[1].question).toBe('Come miglioro questo codice?');
  });

  it('vale chiunque fosse stato scelto per scrivere', async () => {
    for (const writer of ['anthropic', 'auto'] as const) expect((await run({ ...mode, writer })).order).toEqual(FLOW);
  });

  it('se Claude non risponde ChatGPT lavora da solo, con le parole dell’utente e nient’altro', async () => {
    for (const code of ['timeout', 'no_credit'] as const) {
      const { order, turn, calls } = await run(mode, (p, r) => (p === 'anthropic' ? [code] : `${p}:${r}`));
      expect(order).toEqual(FLOW);
      expect(calls[1].instruction).toBe('');
      expect(turn.status).toBe('done');
      expect(turn.notices[0]).toContain('senza le indicazioni di Claude');
    }
  });

  it('se ChatGPT non risponde lo sostituisce Claude', async () => {
    const { order, turn } = await run(mode, (p, r) => (p === 'openai' ? ['timeout'] : `${p}:${r}`));
    expect(order).toEqual([...FLOW, 'anthropic:synthesis']);
    expect(turn.status).toBe('done');
    expect(turn.notices[0]).toContain('Risponde Claude');
    expect((await run(mode, () => ['timeout'])).turn.status).toBe('error');
  });
});

describe('risposta diretta', () => {
  it.each(['openai', 'anthropic'] as const)('usa solo %s senza far riscrivere il testo', async (writer) => {
    const { calls, turn } = await run({ mode: 'direct', writer });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ provider: writer, role: 'synthesis', instruction: '', question: turn.question });
    expect(finalStep(turn)?.provider).toBe(writer);
  });
  it('un errore non coinvolge un secondo provider', async () => {
    const { calls, turn } = await run({ mode: 'direct', writer: 'anthropic' }, () => ['timeout']);
    expect(calls).toHaveLength(1);
    expect(turn.status).toBe('error');
  });
});
