import { describe, expect, it } from 'vitest';
import { applyCodeEvent, type Ask, type CodeConfig, type CodeEvent, type CodeStep, type CodeTask } from '@/lib/code';
import { covers, parseOpinion, parseSplit, withoutSplit } from '@/lib/split';
import type { Provider } from '@/lib/types';
import type { StageCall } from '@/server/code-agents';
import { workTogether } from '@/server/code-together';
import { appError, CouncilError } from '@/server/errors';

const CONFIG: CodeConfig = {
  provider: 'anthropic',
  folder: '/x',
  model: 'claude-opus-5-6',
  effort: 'high',
  access: 'edit',
  partner: { model: 'gpt-6.2-sol', effort: 'low' },
};
type Call = { provider: Provider; kind: CodeStep['kind']; access: string; model: string; prompt: string; fresh?: boolean; avoid?: string[] };
type Reply = string | Error;

/** Simula i due agenti dopo la preparazione del prompt, scritta da Claude. `split`: come ha deciso di dividere.
 * `reply` decide cosa risponde ognuno. */
async function play(
  reply: (c: Call, n: number) => Reply | Promise<Reply>,
  { config = CONFIG, allow = true, split = '', abort = new AbortController() } = {},
) {
  const calls: Call[] = [];
  const asks: Omit<Ask, 'id'>[] = [];
  let task: CodeTask = {
    id: 't', sessionId: 's', prompt: 'p', config, demo: false, status: 'running', items: [], notices: [], createdAt: 0,
  };
  const emit = (ev: CodeEvent) => (task = applyCodeEvent(task, ev));
  let error: unknown;
  try {
    await workTogether({
      config,
      request: 'Sistema il login',
      brief: { plan: withoutSplit(split), by: 'anthropic', split: parseSplit(split) ?? undefined },
      signal: abort.signal,
      emit,
      ask: async (q) => (asks.push(q), { allow }),
      run: async (provider, call: StageCall) => {
        const c: Call = { provider, kind: call.stage!, access: call.config.access, model: call.config.model, prompt: call.prompt, fresh: call.fresh, avoid: call.avoid };
        calls.push(c);
        const r = await reply(c, calls.filter((x) => x.kind === c.kind && x.provider === provider).length);
        call.onUsage?.({ input: 9, cacheRead: 0, cacheWrite: 0, output: 0 });
        if (r instanceof Error) throw r;
        if (c.kind === 'work' || c.kind === 'join') {
          call.emit({ type: 'item', item: { id: '1', status: 'done', kind: 'edit', files: [{ path: 'login.ts', kind: 'update', diff: '+ok' }] } });
        }
        call.emit({ type: 'item', item: { id: '2', status: 'done', kind: 'text', text: r } });
        call.emit({ type: 'usage', usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, cost: 0.5 });
      },
    });
  } catch (e) {
    error = e;
  }
  return { calls, asks, task, error: error as CouncilError | undefined, flow: calls.map((c) => `${c.provider}:${c.kind}`) };
}
/** Il piano comune: `parts` come `[chi, cosa, file]`. */
const plan = (parts: [string, string, string[]?][], extra: object = {}) =>
  `Il piano.\n\n<divisione>\n${JSON.stringify({ parti: parts.map(([chi, cosa, file]) => ({ chi, cosa, file })), ...extra })}\n</divisione>`;
const PARTS: [string, string, string[]][] = [['Claude', 'la pagina', ['src/pagina.ts']], ['Codex', 'il server', ['./server/']]];
const BOTH = plan(PARTS, { prima: null });
/** Quando uno deve aspettare l'altro. */
const TURNS = plan(PARTS, { prima: 'Claude' });
const YES = 'Tutto bene.\n\nVERDETTO: CONCORDO';

/** Risposte tranquille: ognuno fa il suo e il piano va bene. */
const reply = (over: Partial<Record<CodeStep['kind'], Reply>> = {}) => (c: Call): Reply => over[c.kind] ?? (c.kind === 'agree' ? YES : `testo ${c.kind} ${c.provider}`);
const FLOW = ['openai:agree', 'anthropic:work', 'openai:work', 'openai:join'];
const IN_TURN = ['openai:agree', 'anthropic:work', 'openai:join'];
const busy = (p: Provider) => new CouncilError(appError('no_credit', p));

describe('metà lavoro a testa', () => {
  it('ogni intervento tiene il conto dei suoi token', async () => {
    const { task } = await play(reply(), { split: BOTH });
    expect(task.steps!.every((s) => s.usage?.input === 1 && s.talk! > 0)).toBe(true);
    const lost = await play((c) => (c.provider === 'openai' ? busy('openai') : 'fatto'), { split: plan([['Codex', 'tutto']]) });
    // Chi non ce la fa ha comunque consumato; a chi lavora da solo non arriva nulla in più.
    expect(lost.task.steps![0]).toMatchObject({ status: 'error', usage: { input: 9 }, talk: 0 });
  });

  it('si accordano, lavorano nello stesso momento e alla fine uno prova l’insieme', async () => {
    const { calls, flow, task, error, asks } = await play(reply(), { split: BOTH });
    expect(error).toBeUndefined();
    expect(flow).toEqual(FLOW);
    expect(calls.map((c) => c.access)).toEqual(['read', 'edit', 'edit', 'edit']);
    expect(calls[1].prompt).toContain('Fai solo la tua parte:\n- la pagina (file: src/pagina.ts)');
    expect(calls[1].prompt).toContain('nello stesso momento');
    expect(calls[1].avoid).toEqual(['./server/']);
    expect(calls[2].avoid).toEqual(['src/pagina.ts']);
    // Prova chi non ha preparato il lavoro: così nessuno ha un passaggio pesante in più.
    expect(calls[3].prompt).toContain('testo work anthropic');
    expect(calls[3].prompt).toContain('Non rifarle');
    expect(asks).toEqual([]);
    expect(task.notices).toEqual([]);
    expect(task.cost).toBe(2);
  });

  it('lavorano davvero insieme, ma a turno se servono gli stessi file o uno deve aspettare', async () => {
    const together = async (split: string) => {
      let open = 0;
      let max = 0;
      const { flow } = await play(
        async (c) => {
          if (c.kind !== 'work') return reply()(c);
          max = Math.max(max, ++open);
          await new Promise((r) => setTimeout(r, 5));
          open--;
          return 'fatto';
        },
        { split },
      );
      return { max, order: flow.slice(1) };
    };
    expect(await together(BOTH)).toMatchObject({ max: 2 });
    expect(await together(plan([['Claude', 'a', ['src']], ['Codex', 'b', ['src/b.ts']]]))).toEqual({ max: 1, order: ['anthropic:work', 'openai:join'] });
    expect(await together(plan([['Claude', 'a', ['a.ts']], ['Codex', 'b', ['b.ts']]], { prima: 'Codex' }))).toEqual({ max: 1, order: ['openai:work', 'anthropic:join'] });
    expect((await together(plan([['Claude', 'a'], ['Codex', 'b', ['b.ts']]]))).max).toBe(1);
  });

  it('a turno il secondo parte dal lavoro del primo', async () => {
    const { calls, flow, task, error, asks } = await play(reply(), { split: TURNS });
    expect(error).toBeUndefined();
    expect(flow).toEqual(IN_TURN);
    expect(calls.map((c) => c.avoid)).toEqual([undefined, [], []]);
    expect(calls.map((c) => c.access)).toEqual(['read', 'edit', 'edit']);
    // Le parole dell'utente arrivano per prime e intatte.
    expect(calls.slice(1).every((c) => c.prompt.startsWith('Sistema il login\n'))).toBe(true);
    expect(calls[1].prompt).toContain('Fai solo la tua parte:\n- la pagina (file: src/pagina.ts)');
    expect(calls[1].prompt).toContain('Non provare l’insieme');
    expect(calls[2].prompt).toContain('Sistema il login');
    expect(calls[2].prompt).toContain('testo work anthropic');
    expect(calls[2].prompt).toContain('Fai solo la tua parte:\n- il server (file: ./server/)');
    expect(calls[2].prompt).toContain('Non rifarla e non ricontrollarla');
    expect(asks).toEqual([]);
    expect(task.notices).toEqual([]);
    expect(task.cost).toBe(1.5);
    // I due agenti usano gli stessi numeri per i passaggi: non devono sovrascriversi.
    expect(new Set(task.items.map((i) => i.id)).size).toBe(task.items.length);
  });

  it('per accordarsi basta poco sforzo, senza i ricordi della sessione', async () => {
    const config: CodeConfig = { ...CONFIG, partner: { model: 'gpt-6.2-sol', effort: 'medium' } };
    const { calls, task } = await play(reply(), { config, split: BOTH });
    expect(calls.map((c) => [c.model, !!c.fresh])).toEqual([['gpt-6.2-sol', true], ['claude-opus-5-6', false], ['gpt-6.2-sol', false], ['gpt-6.2-sol', false]]);
    expect(task.steps!.map((s) => s.effort)).toEqual(['low', 'high', 'medium', 'medium']);
  });

  it('se l’altro cambia il piano vale la sua versione, senza altri giri', async () => {
    const other = plan([['Claude', 'solo i testi'], ['Codex', 'tutto il resto']], { prima: 'Codex' }).replace('Il piano.', 'Manca un caso.');
    const { flow, calls, task } = await play(reply({ agree: other }), { split: BOTH });
    expect(flow).toEqual(['openai:agree', 'openai:work', 'anthropic:join']);
    expect(calls[1].prompt).toContain('Manca un caso.');
    expect(calls[1].prompt).toContain('- tutto il resto');
    expect(task.steps![0]).toMatchObject({ agrees: false, split: { parts: [{ title: 'solo i testi' }, { title: 'tutto il resto' }] } });
    expect(task.items.some((i) => 'text' in i && i.text.includes('divisione'))).toBe(false);
  });

  it('un lavoro solo lo fa uno solo, con le parole dell’utente e nient’altro', async () => {
    const one = await play(reply(), { split: plan([['Codex', 'tutto', ['login.ts']]]) });
    expect(one.calls).toMatchObject([{ provider: 'openai', kind: 'work', access: 'edit', prompt: 'Sistema il login' }]);
    expect((await play(reply())).flow).toEqual(['anthropic:work']);
    const lost = await play((c) => (c.provider === 'openai' ? busy('openai') : 'fatto'), { split: plan([['Codex', 'tutto']]) });
    expect(lost.flow).toEqual(['openai:work', 'anthropic:work']);
    expect(lost.calls[1].prompt).toContain('guarda nei file cosa c’è già');
    expect(lost.task.notices[0]).toMatch(/Continua Claude Agent/);
  });

  it('se l’accordo non riesce vale il piano già scritto', async () => {
    const { flow, error } = await play((c) => (c.kind === 'agree' ? busy('openai') : reply()(c)), { split: BOTH });
    expect(error).toBeUndefined();
    expect(flow).toEqual(FLOW);
  });

  it('nel cloud vale il piano di chi prepara, e ogni intervento riceve la richiesta intera', async () => {
    const { calls, flow } = await play(reply(), { split: BOTH, config: { ...CONFIG, cloud: { base: 'main' } } });
    // Lì prepara sempre Codex, quindi prova Claude; qui la preparazione è di Claude.
    expect(flow).toEqual(FLOW.slice(1));
    expect(calls.every((c) => c.prompt.includes('Sistema il login'))).toBe(true);
  });

  it('se la prova finale non riesce la fa l’altro', async () => {
    const { flow, error, calls } = await play((c) => (c.kind === 'join' && c.provider === 'openai' ? busy('openai') : reply()(c)), { split: BOTH });
    expect(error).toBeUndefined();
    expect(flow).toEqual([...FLOW, 'anthropic:join']);
    expect(calls[4].prompt).toContain('testo work openai');
  });

  it('in sola lettura rispondono insieme solo a domande separate', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'read' };
    const one = await play(reply(), { config, split: plan([['Codex', 'come funziona']]) });
    expect(one.calls).toMatchObject([{ provider: 'openai', kind: 'answer', access: 'read', prompt: 'Sistema il login' }]);
    const split = plan([['Claude', 'come funziona'], ['Codex', 'se il login è sicuro']]);
    const two = await play((c) => `risposta ${c.provider}`, { config, split });
    expect(two.flow).toEqual(['anthropic:plan', 'openai:plan']);
    expect(two.calls[1].prompt).toContain('se il login è sicuro');
    // Le due risposte arrivano come sono, senza pagare chi le riscriva.
    expect(two.task.items.at(-1)).toMatchObject({ kind: 'text', text: 'risposta anthropic\n\nrisposta openai' });
    expect(two.task.steps!.at(-1)).toMatchObject({ kind: 'answer', joined: true, status: 'done' });
    const lost = await play((c) => (c.provider === 'openai' ? busy('openai') : reply()(c)), { config, split });
    expect(lost.flow).toEqual(['anthropic:plan', 'openai:plan', 'anthropic:plan']);
    expect(lost.error).toBeUndefined();
    expect(lost.task.notices[0]).toMatch(/La parte di Codex la completa Claude Agent/);
  });

  it('si ferma se nessuno dei due può lavorare', async () => {
    const { error, flow } = await play((c) => (c.kind === 'agree' ? YES : busy(c.provider)), { split: BOTH });
    expect(error?.app.code).toBe('no_credit');
    expect(flow).toEqual(FLOW.slice(0, 3));
  });

  it('si interrompe senza avviare altri interventi', async () => {
    const abort = new AbortController();
    const { error, flow } = await play((c) => (c.kind === 'work' && abort.abort(), YES), { abort });
    expect(error?.app.code).toBe('stopped');
    expect(flow.some((f) => f.endsWith('join'))).toBe(false);
  });

  it('con “Chiede prima” chiede il permesso anche per Codex', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'ask' };
    const yes = await play(reply(), { config, split: BOTH });
    expect(yes.asks).toHaveLength(1);
    expect(yes.asks[0]).toMatchObject({ by: 'openai', detail: 'il server\n  ./server/' });
    const no = await play(reply(), { config, allow: false, split: BOTH });
    expect(no.flow).toEqual(['openai:agree', 'anthropic:work']);
    expect(no.calls[1].prompt).toBe('Sistema il login');
    expect(no.task.notices[0]).toMatch(/fa tutto Claude Agent/);
  });

  it('con “Fa tutto da solo” non chiede nulla', async () => {
    const { asks, calls } = await play(reply(), { config: { ...CONFIG, access: 'auto' }, split: BOTH });
    expect(asks).toEqual([]);
    expect(calls.map((c) => c.access)).toEqual(['read', 'auto', 'auto', 'auto']);
  });

  it('se uno dei due non finisce, l’altro completa solo ciò che manca', async () => {
    const half = await play((c) => (c.kind === 'work' && c.provider === 'openai' ? busy('openai') : reply()(c)), { split: BOTH });
    expect(half.error).toBeUndefined();
    expect(half.flow).toEqual([...FLOW.slice(0, 3), 'anthropic:join']);
    expect(half.calls[3].prompt).toContain('Fai solo la tua parte:\n- il server (file: ./server/)\n');
    expect(half.task.notices[0]).toMatch(/La parte di Codex la completa Claude Agent/);

    const start = await play((c) => (c.kind === 'work' ? busy('anthropic') : reply()(c)), { split: TURNS });
    expect(start.error).toBeUndefined();
    expect(start.flow).toEqual(IN_TURN);
    expect(start.calls[2].prompt).toContain('- la pagina (file: src/pagina.ts)\n- il server (file: ./server/)');
    expect(start.task.notices[0]).toMatch(/La parte di Claude Agent la completa Codex/);
    const end = await play((c) => (c.kind === 'join' && c.provider === 'openai' ? busy('openai') : reply()(c)), { split: TURNS });
    expect(end.error).toBeUndefined();
    expect(end.flow).toEqual([...IN_TURN, 'anthropic:join']);
    expect(end.calls[3].prompt).toContain('Fai solo la tua parte:\n- il server (file: ./server/)\n');
  });
});

describe('lettura della divisione', () => {
  it('accetta blocchi imprecisi e rifiuta quelli incompleti', () => {
    expect(parseSplit('x\n```json\n<divisione>{"parti":[{"chi":"Claude Agent","cosa":" a ","file":["", 3, "b"]}]}</divisione>\n```')).toEqual({
      parts: [{ provider: 'anthropic', title: 'a', files: ['b'] }],
    });
    for (const bad of ['niente', '<divisione>{"parti":', '<divisione>{"parti":[{"chi":"Mario","cosa":"a"}]}</divisione>', '<divisione>null</divisione>'])
      expect(parseSplit(bad)).toBeNull();
    expect(withoutSplit('Il piano.\n\n<divisione>\n{"par')).toBe('Il piano.');
  });

  it('nel parere dell’altro la sua divisione vale più del verdetto', () => {
    expect(parseOpinion(YES)).toEqual({ text: 'Tutto bene.', agrees: true });
    expect(parseOpinion(`Cambio.\nVERDETTO: CONCORDO\n${BOTH.slice(BOTH.indexOf('<'))}`)).toMatchObject({ text: 'Cambio.', agrees: false, split: { parts: [{ provider: 'anthropic' }, { provider: 'openai' }] } });
  });

  it('riconosce i file di una cartella', () => {
    expect(covers(['src/'], 'src/a.ts')).toBe(true);
    expect(covers(['./src/**'], 'SRC\\a.ts')).toBe(true);
    expect(covers(['src/a.ts'], 'src/a.tsx')).toBe(false);
    expect(covers(['.'], 'qualunque')).toBe(true);
  });
});
