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

describe('lavoro diviso', () => {
  const mode = { mode: 'split', writer: 'anthropic', openaiEffort: 'high', anthropicEffort: 'high' } as const;
  const block = (extra = {}) =>
    `Il piano.\n<divisione>\n${JSON.stringify({ parti: [{ chi: 'ChatGPT', cosa: 'i conti' }, { chi: 'Claude', cosa: 'il testo' }], prima: null, ...extra })}\n</divisione>`;
  const YES = 'Bene.\nVERDETTO: CONCORDO';
  const replies = (over: Partial<Record<StepRole, Reply>> = {}) => (p: Provider, r: StepRole): Reply =>
    over[r] ?? (r === 'split' ? block() : r === 'agree' ? YES : `${p}:${r}`);

  const FLOW = ['anthropic:split', 'openai:agree', 'anthropic:part', 'openai:part'];

  it('trovano una soluzione comune, poi scrivono metà a testa nello stesso momento', async () => {
    const past = Array.from({ length: 6 }, (_, i) => ({ question: `d${i}`, answer: `r${i}` }));
    const { turn, calls, order } = await run({ ...mode, openaiEffort: 'low', anthropicEffort: 'low' }, replies(), undefined, past);
    expect(order).toEqual(FLOW);
    expect(turn.status).toBe('done');
    expect(turn.notices).toEqual([]);
    // chi legge vede il piano senza il blocco tecnico
    expect(turn.steps[0]).toMatchObject({ text: 'Il piano.', split: { parts: [{ provider: 'openai', title: 'i conti' }, { provider: 'anthropic' }] } });
    expect(turn.steps[1]).toMatchObject({ text: 'Bene.', agrees: true });
    expect(calls[2].instruction).toContain('avesse chiesto solo questa:\n- il testo\n');
    expect(calls[3].instruction).toContain('avesse chiesto solo questa:\n- i conti\n');
    expect(calls[3].instruction).not.toContain('anthropic:part');
    // Le due metà diventano la risposta senza pagare chi la riscriva.
    expect(finalStep(turn)).toMatchObject({ text: 'anthropic:part\n\nopenai:part', joined: true, status: 'done' });
    expect(finalStep(turn)?.usage).toBeUndefined();
    // I modelli sono sempre quelli scelti, chi scrive vede tutta la conversazione e può cercare sul web.
    expect(calls.map((c) => [c.model, c.history.length, c.web])).toEqual([['claude-sonnet-5-6', 6, false], ['gpt-6.2-sol', 2, false], ['claude-sonnet-5-6', 6, true], ['gpt-6.2-sol', 6, true]]);
  });

  it('se l’altro cambia il piano vale la sua versione, senza altri giri', async () => {
    const other = block({ parti: [{ chi: 'ChatGPT', cosa: 'il grafico' }, { chi: 'Claude', cosa: 'il resto' }] }).replace('Il piano.', 'Manca il grafico.');
    const { order, calls, turn } = await run(mode, replies({ agree: other }));
    expect(order).toEqual(FLOW);
    expect(turn.steps[1]).toMatchObject({ text: 'Manca il grafico.', agrees: false, split: { parts: [{ title: 'il grafico' }, { title: 'il resto' }] } });
    expect(calls[3].instruction).toMatch(/Il piano\.\n\nManca il grafico\.[\s\S]*Fai solo la tua parte, come se l'utente avesse chiesto solo questa:\n- il grafico\n/);
  });

  it('risponde uno solo quando non c’è nulla da dividere', async () => {
    const { order, turn } = await run(mode, replies({ split: 'Ciao!\n<divisione>\n{"parti": [], "pronta": true}\n</divisione>' }));
    expect(order).toEqual(['anthropic:split']);
    expect(turn.status).toBe('done');
    expect(finalStep(turn)).toMatchObject({ text: 'Ciao!', provider: 'anthropic', phase: 3 });
  });

  it('se è una cosa sola risponde uno solo, con le parole dell’utente e nient’altro', async () => {
    const solo = (split: string) => run(mode, replies({ split }));
    const { order, calls, turn } = await solo(block({ parti: [{ chi: 'ChatGPT', cosa: 'tutto' }] }));
    expect(order).toEqual(['anthropic:split', 'openai:synthesis']);
    expect(calls[1]).toMatchObject({ instruction: '', system: NATIVE, web: true });
    expect(finalStep(turn)).toMatchObject({ text: 'openai:synthesis', provider: 'openai' });
    // Un piano che non si capisce, o una risposta lunga data senza ragionarci: lavora chi coordina, senza parti inventate.
    const long = `${'Una frase. '.repeat(60)}\n<divisione>\n{"parti": [], "pronta": true}\n</divisione>`;
    for (const split of ['Nessun blocco.', long]) expect((await solo(split)).order).toEqual(['anthropic:split', 'anthropic:synthesis']);
    const lost = await run(mode, (p, r) => (r === 'synthesis' && p === 'anthropic' ? ['timeout'] : replies({ split: 'x' })(p, r)));
    expect(lost.order).toEqual(['anthropic:split', 'anthropic:synthesis', 'openai:synthesis']);
    expect(lost.turn.status).toBe('done');
  });

  it('lavorano davvero nello stesso momento', async () => {
    const { events } = await run(mode, replies());
    const parts = events.flatMap((e) => (e.type === 'step_start' && e.step.role === 'part' ? [e.step.id] : []));
    const at = (type: string, id: string) => events.findIndex((e) => e.type === type && ('step' in e ? e.step.id : 'id' in e && e.id) === id);
    expect(at('step_start', parts[1])).toBeLessThan(at('step_done', parts[0]));
  });

  it('se uno dei due non risponde, l’altro fa solo la metà che manca', async () => {
    for (const lost of ['openai', 'anthropic'] as const) {
      const able = lost === 'openai' ? 'anthropic' : 'openai';
      const { order, calls, turn } = await run(mode, (p, r) => (r === 'part' && p === lost ? ['timeout'] : replies()(p, r)));
      expect(order).toEqual([...FLOW, `${able}:part`]);
      expect(calls[4].instruction).toContain(`avesse chiesto solo questa:\n- ${lost === 'openai' ? 'i conti' : 'il testo'}\n`);
      expect(turn.notices).toEqual([expect.stringMatching(/La parte di .* la fa /)]);
      expect(finalStep(turn)?.text).toBe(`${able}:part\n\n${able}:part`);
      expect(turn.status).toBe('done');
    }
    const none = await run(mode, (p, r) => (r === 'split' ? replies()(p, r) : ['timeout']));
    expect(none.turn.status).toBe('error');
  });

  it('se chi coordina non risponde fa tutto l’altro, in un intervento', async () => {
    const { turn, order } = await run(mode, (p, r) => (p === 'anthropic' ? ['timeout'] : replies()(p, r)));
    expect(order).toEqual(['anthropic:split', 'openai:synthesis']);
    expect(turn.status).toBe('done');
    expect(turn.notices[0]).toContain('Risponde ChatGPT');
  });

  it('lo sforzo alto serve a chi risolve e a chi scrive, non a chi organizza', async () => {
    const { calls } = await run({ ...mode, openaiEffort: 'max', anthropicEffort: 'high', openaiModel: 'gpt-6.3-astra', anthropicModel: 'claude-opus-5-6' }, replies());
    expect(calls.map((c) => `${c.model}:${c.effort}`)).toEqual(['claude-opus-5-6:low', 'gpt-6.3-astra:low', 'claude-opus-5-6:high', 'gpt-6.3-astra:max']);
  });
});
