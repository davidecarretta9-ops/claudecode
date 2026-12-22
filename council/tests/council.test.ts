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

describe('lavoro diviso', () => {
  // Con uno sforzo alto non prova il modello leggero: qui si guarda cosa succede dopo.
  const mode = { mode: 'split', writer: 'anthropic', openaiEffort: 'high', anthropicEffort: 'high' } as const;
  const block = (extra = {}) =>
    `Il piano.\n<divisione>\n${JSON.stringify({ parti: [{ chi: 'ChatGPT', cosa: 'i conti' }, { chi: 'Claude', cosa: 'il testo' }], prima: null, ...extra })}\n</divisione>`;
  const YES = 'Bene.\nVERDETTO: CONCORDO';
  const replies = (over: Partial<Record<StepRole, Reply>> = {}) => (p: Provider, r: StepRole): Reply =>
    over[r] ?? (r === 'split' ? block() : r === 'agree' ? YES : `${p}:${r}`);

  it('decidono il piano, si dividono le parti e uno le unisce', async () => {
    const { turn, calls, order } = await run(mode, replies());
    expect(order).toEqual(['anthropic:split', 'openai:agree', 'anthropic:part', 'openai:part', 'openai:check', 'anthropic:synthesis']);
    expect(turn.status).toBe('done');
    // chi legge vede il piano senza il blocco tecnico
    expect(turn.steps[0]).toMatchObject({ text: 'Il piano.', split: { parts: [{ provider: 'openai', title: 'i conti' }, { provider: 'anthropic' }] } });
    expect(turn.steps[2].split?.parts.map((p) => p.title)).toEqual(['il testo']);
    expect(calls[2].instruction).toContain('fai solo la tua parte.\n- il testo\n');
    for (const t of ['openai:part', 'anthropic:part', 'openai:check']) expect(calls[5].instruction).toContain(t);
  });

  it('se l’altro non è d’accordo il piano cambia, una volta sola', async () => {
    const { order, calls } = await run(mode, replies({ agree: 'Manca il grafico.\nVERDETTO: NON CONCORDO' }));
    expect(order.slice(0, 4)).toEqual(['anthropic:split', 'openai:agree', 'anthropic:split', 'anthropic:part']);
    expect(calls[2].instruction).toContain('Manca il grafico.');
  });

  it('se una parte dipende dall’altra lavorano a turno', async () => {
    const { order, calls } = await run(mode, replies({ split: block({ prima: 'ChatGPT' }) }));
    expect(order.slice(2, 4)).toEqual(['openai:part', 'anthropic:part']);
    expect(calls[2].instruction).not.toContain('anthropic:part');
    expect(calls[3].instruction).toContain('openai:part');
  });

  it('a una domanda facile risponde il modello più leggero, con una chiamata', async () => {
    const easy = { mode: 'split', writer: 'anthropic' } as const;
    const { calls, turn } = await run(easy, () => 'Ciao!');
    expect(calls.map((c) => [c.role, c.model, c.effort])).toEqual([['quick', 'claude-haiku-5-5', 'low']]);
    expect(finalStep(turn)).toMatchObject({ text: 'Ciao!', phase: 3 });
    // Se passa la mano, o non risponde, si continua con il modello scelto.
    const direct = 'Fatto.\n<divisione>\n{"parti": [], "pronta": true, "controllo": false}\n</divisione>';
    for (const first of ['<passa/>', ['timeout'] as ErrorCode[], ['model_unavailable'] as ErrorCode[]]) {
      const hard = await run(easy, (_, r) => (r === 'quick' ? first : direct));
      expect(hard.calls.map((c) => c.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6']);
      expect(hard.turn.status).toBe('done');
      expect(finalStep(hard.turn)?.text).toBe('Fatto.');
      expect(hard.turn.steps[0].text).not.toContain('passa/');
    }
  });

  it('a una domanda semplice risponde uno solo, con una chiamata', async () => {
    const { order, turn } = await run(mode, replies({ split: 'Ciao!\n<divisione>\n{"parti": [], "pronta": true, "controllo": false}\n</divisione>' }));
    expect(order).toEqual(['anthropic:split']);
    expect(turn.status).toBe('done');
    expect(finalStep(turn)).toMatchObject({ text: 'Ciao!', provider: 'anthropic', phase: 3 });
  });

  it('se sbagliare costa caro l’altro controlla: due chiamate, tre se c’è da correggere', async () => {
    const ready = 'La risposta.\n<divisione>\n{"parti": [], "pronta": true, "controllo": true}\n</divisione>';
    const good = await run(mode, replies({ split: ready, check: YES }));
    expect(good.order).toEqual(['anthropic:split', 'openai:check']);
    expect(good.calls[1].instruction).toContain('La risposta.');
    expect(finalStep(good.turn)).toMatchObject({ text: 'La risposta.', provider: 'anthropic' });
    const bad = await run(mode, replies({ split: ready, check: 'Manca un caso.\nVERDETTO: NON CONCORDO' }));
    expect(bad.order).toEqual(['anthropic:split', 'openai:check', 'anthropic:synthesis']);
    expect(bad.turn.steps[0]).toMatchObject({ role: 'part', phase: 2, split: undefined });
    for (const t of ['La risposta.', 'Manca un caso.']) expect(bad.calls[2].instruction).toContain(t);
  });

  it('chi valuta usa il modello equilibrato e vede solo la fine della conversazione', async () => {
    const past = Array.from({ length: 6 }, (_, i) => ({ question: `d${i}`, answer: `r${i}` }));
    const { calls } = await run({ ...mode, openaiModel: 'gpt-6.3-astra', anthropicModel: 'claude-opus-5-6' }, replies(), undefined, past);
    expect(calls.map((c) => [c.role, c.model, c.history.length])).toEqual([
      ['split', 'claude-opus-5-6', 6],
      ['agree', 'gpt-6.2-sol', 1],
      ['part', 'claude-opus-5-6', 6],
      ['part', 'gpt-6.3-astra', 6],
      ['check', 'gpt-6.2-sol', 1],
      ['synthesis', 'claude-opus-5-6', 6],
    ]);
  });

  it('se non si divide, la risposta di uno va bene così quando l’altro la approva', async () => {
    const solo = block({ parti: [{ chi: 'ChatGPT', cosa: 'tutto' }] });
    const good = await run(mode, replies({ split: solo, check: YES }));
    expect(good.order).toEqual(['anthropic:split', 'openai:part', 'anthropic:check']);
    expect(finalStep(good.turn)).toMatchObject({ text: 'openai:part', provider: 'openai' });
    expect(good.turn.writer?.provider).toBe('openai');
    const bad = await run(mode, replies({ split: solo, check: 'Manca un caso.\nVERDETTO: NON CONCORDO' }));
    expect(bad.order).toEqual(['anthropic:split', 'openai:part', 'anthropic:check', 'openai:synthesis']);
    expect(bad.calls[3].instruction).toContain('Manca un caso.');
    const unreadable = await run(mode, replies({ split: 'Nessun blocco.', check: YES }));
    expect(unreadable.order).toEqual(['anthropic:split', 'anthropic:part', 'openai:check']);
  });

  it('lo sforzo alto serve a chi risolve e a chi scrive, non a chi organizza', async () => {
    const { calls } = await run({ ...mode, openaiEffort: 'max', anthropicEffort: 'high' }, replies());
    expect(calls.map((c) => `${c.role}:${c.effort}`)).toEqual(['split:high', 'agree:low', 'part:high', 'part:max', 'check:low', 'synthesis:high']);
  });

  it('se uno dei due non finisce, la sua parte la fa l’altro', async () => {
    const { turn, order, calls } = await run(mode, (p, r) => (p === 'openai' && r === 'part' ? ['timeout'] : replies()(p, r)));
    expect(order.slice(2)).toEqual(['anthropic:part', 'openai:part', 'anthropic:part', 'openai:check', 'anthropic:synthesis']);
    expect(calls[4].instruction).toContain('ChatGPT non è riuscito a fare la sua parte: falla tu.\n- i conti');
    expect(turn.status).toBe('done');
    expect(turn.notices[0]).toContain('La parte di ChatGPT la fa Claude.');
  });

  it('se chi coordina non risponde prosegue l’altro', async () => {
    const { turn, order } = await run(mode, (p, r) => (p === 'anthropic' ? ['timeout'] : replies()(p, r)));
    expect(order).toEqual(['anthropic:split', 'openai:analysis', 'openai:critique', 'openai:synthesis']);
    expect(turn.status).toBe('done');
  });
});
