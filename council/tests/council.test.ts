import { NATIVE } from '@/server/prompts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '@/lib/catalog';
import { applyEvent, finalStep } from '@/lib/turn';
import type { ErrorCode, Provider, SessionConfig, StepRole, Turn, TurnEvent } from '@/lib/types';
import { deliberate, MAX_ROUNDS } from '@/server/council';
import { CouncilError } from '@/server/errors';
import type { CallRequest, Caller } from '@/server/providers';

const usage = { input: 1000, cacheRead: 0, cacheWrite: 0, output: 1000 };

type Reply = string | ErrorCode[] | 'hang';

/** Finto modello: decide la risposta in base a chi parla e in che ruolo. Un array è un errore. */
async function run(
  config: Partial<SessionConfig>,
  reply: (p: Provider, role: StepRole, round?: number) => Reply = (p, role) => `${p}:${role}`,
  signal = new AbortController().signal,
  history: CallRequest['history'] = [],
) {
  const calls: CallRequest[] = [];
  const events: TurnEvent[] = [];
  const call: Caller = async (req) => {
    calls.push(req);
    req.onUsage?.({ input: 3, cacheRead: 0, cacheWrite: 0, output: 1 });
    const r = reply(req.provider, req.role, req.round);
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
    // Le istruzioni e ciò che ha scritto l'altro, non la domanda.
    expect(turn.steps[2].talk).toBe(Math.round(calls[2].instruction.length / 4));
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
    // ognuno critica la proposta dell'altro
    expect(calls[2].instruction).toMatch(/autore="altro modello">\nanthropic:analysis/);
    expect(calls[3].instruction).toMatch(/autore="altro modello">\nopenai:analysis/);
    // la fase 1 è davvero indipendente
    expect(calls[1].instruction).not.toContain('openai:analysis');
    // la sintesi riceve entrambe le proposte e le critiche
    for (const t of ['openai:analysis', 'anthropic:analysis', 'openai:critique', 'anthropic:critique'])
      expect(calls[4].instruction).toContain(t);
  });

  it('passa a ogni modello il suo livello di sforzo', async () => {
    const { calls } = await run({ openaiEffort: 'low', anthropicEffort: 'medium' });
    for (const c of calls) expect(c.effort).toBe(c.provider === 'openai' ? 'low' : 'medium');
  });

  it('se un modello va in timeout prosegue con l’altro e lo dichiara', async () => {
    const { turn, order } = await run({ writer: 'openai' }, (p, r) => (p === 'openai' ? ['timeout'] : `${p}:${r}`));
    expect(turn.status).toBe('done');
    expect(order.slice(2)).toEqual(['anthropic:critique', 'anthropic:synthesis']);
    expect(turn.notices.join()).toContain('Errore timeout. Questa risposta si basa solo su Claude.');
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

  it('corregge finché il critico non concorda', async () => {
    const { turn, order, calls } = await run(devil, (p, r, round) =>
      r === 'review' ? `giro ${round}\nVERDETTO: ${round === 1 ? 'NON CONCORDO' : 'CONCORDO'}` : `${p}:${r}`,
    );
    expect(order).toEqual([
      'anthropic:analysis',
      'openai:criteria',
      'openai:review',
      'anthropic:revision',
      'openai:review',
      'anthropic:synthesis',
    ]);
    const reviews = turn.steps.filter((s) => s.role === 'review');
    expect(reviews.map((s) => s.agrees)).toEqual([false, true]);
    expect(reviews[0].text).toBe('giro 1');
    // il secondo giro vede la proposta corretta, non la prima
    expect(calls[4].instruction).toContain('anthropic:revision');
    expect(calls[4].instruction).not.toContain('anthropic:analysis');
  });

  it('si ferma al limite di giri e chiede di riportare i dubbi rimasti', async () => {
    const { turn, order, calls } = await run(devil, (p, r) => (r === 'review' ? 'VERDETTO: NON CONCORDO' : `${p}:${r}`));
    expect(order.filter((o) => o.endsWith('review'))).toHaveLength(MAX_ROUNDS);
    expect(order.filter((o) => o.endsWith('revision'))).toHaveLength(MAX_ROUNDS - 1);
    expect(calls.at(-1)?.instruction).toContain('obiezioni non sono state risolte');
    expect(turn.status).toBe('done');
  });

  it('se chi propone non risponde, il critico prende il suo posto', async () => {
    const { turn, order } = await run(devil, (p, r) => (p === 'anthropic' ? ['timeout'] : `${p}:${r}`));
    expect(order).toEqual([
      'anthropic:analysis',
      'openai:criteria',
      'openai:analysis',
      'openai:critique',
      'openai:synthesis',
    ]);
    expect(turn.status).toBe('done');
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
    // Claude consuma poco: sforzo basso, poca conversazione e niente web. Chi lavora ha tutto.
    expect(calls.map((c) => [c.model, c.effort, c.history.length, c.web])).toEqual([['claude-opus-5-6', 'low', 2, false], ['gpt-6.2-sol', 'max', 6, true]]);
    expect(calls[1].system).toBe(NATIVE);
    expect(calls[1].instruction).toContain('<indicazioni>\nanthropic:split\n</indicazioni>');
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
