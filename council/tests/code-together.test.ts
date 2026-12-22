import { describe, expect, it } from 'vitest';
import { applyCodeEvent, type Ask, type CodeConfig, type CodeEvent, type CodeStep, type CodeTask } from '@/lib/code';
import { covers, parseSplit, withoutSplit } from '@/lib/split';
import type { Provider } from '@/lib/types';
import type { StageCall } from '@/server/code-agents';
import { KNOWN } from '@/server/code-prompts';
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
type Call = { provider: Provider; kind: CodeStep['kind']; access: string; model: string; prompt: string; avoid?: string[]; fresh?: boolean };
type Reply = string | Error;

/** Simula i due agenti dopo la preparazione del prompt, scritta da Claude. `split`: come ha deciso di dividere.
 * `reply` decide cosa risponde ognuno, `edits` se chi scrive tocca un file. */
async function play(
  reply: (c: Call, n: number) => Reply | Promise<Reply>,
  { config = CONFIG, allow = true, edits = true as boolean | ((c: Call) => string), git = null as string | null | (() => string), split = '', abort = new AbortController() } = {},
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
      brief: { prompt: 'Sistema il login', by: 'anthropic', split: parseSplit(split) ?? undefined },
      signal: abort.signal,
      emit,
      ask: async (q) => (asks.push(q), { allow }),
      changes: async () => (typeof git === 'function' ? git() : git),
      run: async (provider, call: StageCall) => {
        const c: Call = { provider, kind: call.stage!, access: call.config.access, model: call.config.model, prompt: call.prompt, avoid: call.avoid, fresh: call.fresh };
        calls.push(c);
        const r = await reply(c, calls.filter((x) => x.kind === c.kind && x.provider === provider).length);
        if (r instanceof Error) throw r;
        if (edits && (c.kind === 'work' || c.kind === 'join' || c.kind === 'fix')) {
          call.emit({ type: 'item', item: { id: '1', status: 'done', kind: 'edit', files: [{ path: typeof edits === 'function' ? edits(c) : 'login.ts', kind: 'update', diff: '+ok' }] } });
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
const plan = (parts: [string, string, string[]?][], prima: string | null = null, controllo = true) =>
  `Il piano.\n\n<divisione>\n${JSON.stringify({ parti: parts.map(([chi, cosa, file]) => ({ chi, cosa, file })), prima, controllo })}\n</divisione>`;
const SOLO = plan([['Claude', 'tutto', ['login.ts']]]);
const BOTH = plan([['Claude', 'la pagina', ['src/pagina.ts']], ['Codex', 'il server', ['./server/']]]);
const YES = 'Tutto bene.\n\nVERDETTO: CONCORDO';
const NO = 'Manca un caso.\n\nVERDETTO: NON CONCORDO';

/** Risposte tranquille: ognuno fa il suo e chi controlla è d'accordo. */
const reply = (over: Partial<Record<CodeStep['kind'], Reply>> = {}) => (c: Call): Reply =>
  over[c.kind] ?? (c.kind === 'agree' || c.kind === 'review' ? YES : `testo ${c.kind} ${c.provider}`);

describe('anche un lavoro piccolo si divide', () => {
  it('uno fa la modifica, l’altro la completa e la unisce, il primo controlla', async () => {
    const { calls, flow, task, error } = await play(reply(), { split: SOLO });
    expect(error).toBeUndefined();
    expect(flow).toEqual(['anthropic:work', 'openai:join', 'anthropic:review']);
    expect(calls.map((c) => c.access)).toEqual(['edit', 'edit', 'read']);
    // Chi ha preparato il prompt lo conosce già, l'altro lo riceve intero.
    expect(calls[0].prompt).toContain(KNOWN);
    expect(calls[0].prompt).not.toContain('Sistema il login');
    expect(calls[1].prompt).toContain('Sistema il login');
    expect(calls[1].prompt).toContain('testo work anthropic');
    expect(calls[1].prompt).toContain('Poi unisci il lavoro');
    expect(calls[2].prompt).toContain('login.ts');
    expect(task.cost).toBe(1.5);
    expect(task.steps!.at(-1)).toMatchObject({ status: 'done', agrees: true });
    expect(task.items.at(-1)).toMatchObject({ text: 'Tutto bene.' });
    // I due agenti usano gli stessi numeri per i passaggi: non devono sovrascriversi.
    expect(new Set(task.items.map((i) => i.id)).size).toBe(task.items.length);
  });

  it('chi ha già lavorato controlla con i suoi ricordi e il suo modello', async () => {
    const { calls } = await play(reply(), { split: SOLO });
    expect(calls.filter((c) => c.fresh)).toEqual([]);
    expect(calls[2].model).toBe('claude-opus-5-6');
  });

  it('senza una divisione chiara si divide comunque, senza altri giri', async () => {
    expect((await play(reply())).flow).toEqual(['anthropic:work', 'openai:join', 'anthropic:review']);
  });

  it('può cominciare l’altro', async () => {
    const { flow, calls } = await play(reply(), { split: plan([['Codex', 'tutto', ['login.ts']]]) });
    expect(flow).toEqual(['openai:work', 'anthropic:join', 'openai:review']);
    expect(calls[0].prompt).toContain('Sistema il login');
  });

  it('anche nel cloud chi finisce per ultimo unisce il lavoro', async () => {
    const { flow } = await play(reply(), { split: SOLO, config: { ...CONFIG, cloud: { base: 'main' } } });
    expect(flow).toEqual(['anthropic:work', 'openai:join', 'anthropic:review']);
  });

  it('se lavorano a turno il piano non va approvato', async () => {
    const { flow } = await play(reply(), { split: plan([['Claude', 'a', ['a.ts']], ['Codex', 'b', ['b.ts']]], 'Codex') });
    expect(flow).toEqual(['openai:work', 'anthropic:join', 'openai:review']);
  });

  it('corregge una volta sola, poi si ferma', async () => {
    const { flow, calls, task } = await play(reply({ review: NO }), { split: SOLO });
    expect(flow).toEqual(['anthropic:work', 'openai:join', 'anthropic:review', 'openai:fix']);
    expect(calls[3].prompt).toContain('Manca un caso.');
    expect(calls[3].access).toBe('edit');
    expect(task.notices).toEqual([]);
  });

  it('salta il controllo solo per un ritocco davvero piccolo', async () => {
    const tiny = plan([['Claude', 'un testo', ['login.ts']]], null, false);
    const small = await play(reply(), { split: tiny });
    expect(small.flow).toEqual(['anthropic:work', 'openai:join']);
    expect(small.task.notices[0]).toMatch(/modifica piccola/);
    const apart = plan([['Claude', 'a', ['a.ts']], ['Codex', 'b', ['b.ts']]], null, false);
    expect((await play(reply(), { split: apart })).flow).toEqual(['anthropic:work', 'openai:work', 'anthropic:join']);
    // Lo dicono le righe cambiate, non chi le ha scritte.
    let n = 0;
    const big = await play(reply(), { split: tiny, git: () => (n++ ? `--- a\n+++ b\n${'+riga\n'.repeat(151)}` : '') });
    expect(big.flow).toEqual(['anthropic:work', 'openai:join', 'anthropic:review']);
    // Se nella cartella c'erano già altre modifiche contano solo quelle di adesso.
    expect((await play(reply(), { split: tiny, git: '+x\n'.repeat(50) })).flow).toHaveLength(2);
  });

  it('a una domanda rispondono insieme, a un saluto uno solo', async () => {
    const ask = await play((c) => `risposta ${c.kind}`, { split: plan([]), edits: false, git: 'uguale' });
    expect(ask.flow).toEqual(['openai:plan', 'anthropic:work']);
    expect(ask.calls[1].prompt).toContain('risposta plan');
    expect((await play(() => 'Prego!', { split: plan([], null, false), edits: false, git: 'uguale' })).flow).toEqual(['anthropic:work']);
  });

  it('organizzare e controllare non usano lo sforzo più alto', async () => {
    const efforts: string[] = [];
    await play(reply({ review: NO }), { split: SOLO, config: { ...CONFIG, partner: { model: 'gpt-6.2-sol', effort: 'max' } } }).then(({ task }) =>
      efforts.push(...task.steps!.map((s) => `${s.kind}:${s.effort}`)),
    );
    expect(efforts).toEqual(['work:high', 'join:max', 'review:medium', 'fix:max']);
  });

  it('in sola lettura rispondono insieme, tranne a un saluto', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'read' };
    const one = await play(reply(), { config, split: plan([]) });
    expect(one.flow).toEqual(['anthropic:answer']);
    const two = await play(reply(), { config, split: plan([['Codex', 'se il login è sicuro']]) });
    expect(two.flow).toEqual(['openai:plan', 'anthropic:answer']);
    expect(two.calls[0].prompt).toContain('se il login è sicuro');
    expect(two.calls[1].prompt).toContain('testo plan openai');
    expect(two.calls.every((c) => c.access === 'read')).toBe(true);
    expect((await play(reply(), { config })).flow).toEqual(['openai:plan', 'anthropic:answer']);
  });

  it('si ferma se serve l’utente', async () => {
    const key = new CouncilError(appError('invalid_key', 'anthropic'));
    const { error, flow } = await play(() => key, { split: SOLO });
    expect(error?.app.code).toBe('invalid_key');
    expect(flow).toEqual(['anthropic:work', 'openai:work']);
  });

  it('se il controllo non riesce tiene il lavoro e avvisa', async () => {
    const { error, task } = await play((c) => (c.kind === 'review' ? new CouncilError(appError('no_credit', 'anthropic')) : 'ok'));
    expect(error).toBeUndefined();
    expect(task.notices[0]).toMatch(/Claude Agent non l’ha controllato/);
  });

  it('si interrompe senza avviare altri interventi', async () => {
    const abort = new AbortController();
    const { error, flow } = await play((c) => (c.kind === 'work' && abort.abort(), 'ok'), { abort });
    expect(error?.app.code).toBe('stopped');
    expect(flow).toHaveLength(1);
  });
});

describe('parti separate', () => {
  const FLOW = ['openai:agree', 'anthropic:work', 'openai:work', 'anthropic:join', 'openai:review'];

  it('l’altro approva, ognuno fa la sua parte, uno unisce e l’altro controlla', async () => {
    const { calls, flow, task, error, asks } = await play(reply(), { split: BOTH });
    expect(error).toBeUndefined();
    expect(flow).toEqual(FLOW);
    expect(calls.map((c) => c.access)).toEqual(['read', 'edit', 'edit', 'edit', 'read']);
    expect(calls[1].prompt).toContain('Fai solo la tua parte:\n- la pagina (file: src/pagina.ts)');
    expect(calls[1].avoid).toEqual(['./server/']);
    expect(calls[2].avoid).toEqual(['src/pagina.ts']);
    expect(calls[2].prompt).toContain(KNOWN); // l'ha già ricevuta quando ha approvato il piano
    expect(calls[3].prompt).toContain('testo work openai');
    expect(calls[4].prompt).toContain('testo join anthropic');
    expect(asks).toEqual([]);
    expect(task.notices).toEqual([]);
    expect(task.steps!.filter((s) => s.split).map((s) => s.kind)).toEqual(['work', 'work']);
  });

  it('nel cloud ogni intervento riceve la richiesta intera', async () => {
    const { calls } = await play(reply(), { split: BOTH, config: { ...CONFIG, cloud: { base: 'main' } } });
    expect(calls.every((c) => c.prompt.includes('Sistema il login'))).toBe(true);
  });

  it('lavorano davvero nello stesso momento, ma a turno se condividono un file o uno aspetta l’altro', async () => {
    const together = async (split: string) => {
      let open = 0;
      let max = 0;
      const { flow, calls } = await play(
        async (c) => {
          if (c.kind !== 'work') return reply()(c);
          max = Math.max(max, ++open);
          await new Promise((r) => setTimeout(r, 5));
          open--;
          return `fatto ${c.provider}`;
        },
        { split },
      );
      return { max, order: flow.filter((f) => f.endsWith('work')), second: calls.filter((c) => c.kind === 'work' || c.kind === 'join')[1] };
    };
    expect((await together(BOTH)).max).toBe(2);
    const shared = await together(plan([['Claude', 'a', ['src']], ['Codex', 'b', ['src/b.ts']]]));
    expect(shared).toMatchObject({ max: 1, order: ['anthropic:work'] });
    const waiting = await together(plan([['Claude', 'a', ['a.ts']], ['Codex', 'b', ['b.ts']]], 'Codex'));
    expect(waiting).toMatchObject({ max: 1, order: ['openai:work'], second: { avoid: [] } });
    expect(waiting.second.prompt).toContain('fatto openai');
    expect((await together(plan([['Claude', 'a'], ['Codex', 'b', ['b.ts']]]))).max).toBe(1);
  });

  it('se l’altro non è d’accordo il piano cambia, una volta sola', async () => {
    const { flow, calls, task } = await play(reply({ agree: NO, split: SOLO }), { split: BOTH });
    expect(flow).toEqual(['openai:agree', 'anthropic:split', 'anthropic:work', 'openai:join', 'anthropic:review']);
    expect(calls[1].prompt).toContain('Manca un caso.');
    expect(calls[2].prompt).toContain('Il piano.');
    expect(task.items.some((i) => 'text' in i && i.text.includes('divisione'))).toBe(false);
  });

  it('con “Chiede prima” chiede il permesso anche per Codex', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'ask' };
    const yes = await play(reply(), { config, split: BOTH });
    expect(yes.asks).toHaveLength(1);
    expect(yes.asks[0]).toMatchObject({ by: 'openai', detail: 'il server\n  ./server/' });
    const no = await play(reply(), { config, allow: false, split: BOTH });
    expect(no.flow.slice(1)).toEqual(['anthropic:work', 'openai:review']);
    expect(no.calls.every((c) => c.provider === 'anthropic' || c.access === 'read')).toBe(true);
    expect(no.task.notices[0]).toMatch(/fa tutto Claude Agent/);
  });

  it('con “Fa tutto da solo” non chiede nulla', async () => {
    const { asks, calls } = await play(reply(), { config: { ...CONFIG, access: 'auto' }, split: BOTH });
    expect(asks).toEqual([]);
    expect(calls.map((c) => c.access)).toEqual(['read', 'auto', 'auto', 'auto', 'read']);
  });

  it('se uno dei due non finisce, l’altro completa la sua parte', async () => {
    const busy = (p: Provider) => new CouncilError(appError('no_credit', p));
    const helper = await play((c) => (c.kind === 'work' && c.provider === 'openai' ? busy('openai') : reply()(c)), { split: BOTH });
    expect(helper.error).toBeUndefined();
    expect(helper.flow).toEqual(FLOW);
    expect(helper.calls[3].prompt).toMatch(/Codex non ha finito la sua parte.*\n- il server/);
    expect(helper.task.notices[0]).toMatch(/La parte di Codex la completa Claude Agent/);
    const leader = await play((c) => (c.kind === 'work' && c.provider === 'anthropic' ? busy('anthropic') : reply()(c)), { split: BOTH });
    expect(leader.flow.slice(3)).toEqual(['openai:join', 'anthropic:review']);
    const none = await play((c) => (c.kind === 'work' ? busy(c.provider) : reply()(c)), { split: BOTH });
    expect(none.error?.app.code).toBe('no_credit');
  });

  it('segnala a chi unisce i file toccati fuori dalla propria parte', async () => {
    const { calls } = await play(reply(), { split: BOTH, edits: () => 'src/pagina.ts' });
    expect(calls[3].prompt).toContain('ha modificato anche file della tua parte (src/pagina.ts)');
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

  it('riconosce i file di una cartella', () => {
    expect(covers(['src/'], 'src/a.ts')).toBe(true);
    expect(covers(['./src/**'], 'SRC\\a.ts')).toBe(true);
    expect(covers(['src/a.ts'], 'src/a.tsx')).toBe(false);
    expect(covers(['.'], 'qualunque')).toBe(true);
  });
});
