import { describe, expect, it } from 'vitest';
import { applyCodeEvent, type Ask, type CodeConfig, type CodeEvent, type CodeStep, type CodeTask } from '@/lib/code';
import { covers, parseSplit, withoutSplit } from '@/lib/split';
import type { Provider } from '@/lib/types';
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
type Call = { provider: Provider; kind: CodeStep['kind']; access: string; model: string; prompt: string; avoid?: string[] };
type Reply = string | Error;

/** Simula i due agenti: `reply` decide cosa risponde ognuno, `edits` se chi scrive tocca un file. */
async function play(
  reply: (c: Call, n: number) => Reply | Promise<Reply>,
  { config = CONFIG, allow = true, edits = true as boolean | ((c: Call) => string), git = null as string | null, abort = new AbortController() } = {},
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
      prompt: 'Sistema il login',
      signal: abort.signal,
      emit,
      ask: async (q) => (asks.push(q), { allow }),
      changes: async () => git,
      run: async (provider, call) => {
        const c: Call = { provider, kind: call.stage!, access: call.config.access, model: call.config.model, prompt: call.prompt, avoid: call.avoid };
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
const plan = (parts: [string, string, string[]?][], prima: string | null = null) =>
  `Il piano.\n\n<divisione>\n${JSON.stringify({ parti: parts.map(([chi, cosa, file]) => ({ chi, cosa, file })), prima })}\n</divisione>`;
const SOLO = plan([['Claude', 'tutto', ['login.ts']]]);
const BOTH = plan([['Claude', 'la pagina', ['src/pagina.ts']], ['Codex', 'il server', ['./server/']]]);
const YES = 'Tutto bene.\n\nVERDETTO: CONCORDO';
const NO = 'Manca un caso.\n\nVERDETTO: NON CONCORDO';

describe('un lavoro piccolo lo fa uno solo', () => {
  it('pianificano in due, uno scrive e l’altro controlla', async () => {
    const { calls, flow, task, error } = await play((c) => (c.kind === 'split' ? SOLO : c.kind === 'review' ? YES : `testo ${c.kind} ${c.provider}`));
    expect(error).toBeUndefined();
    expect(flow).toEqual(['anthropic:plan', 'openai:plan', 'anthropic:split', 'anthropic:work', 'openai:review']);
    expect(calls.map((c) => c.access)).toEqual(['read', 'read', 'read', 'edit', 'read']);
    expect(calls[1].model).toBe('gpt-6.2-sol');
    expect(calls[2].prompt).toContain('testo plan openai');
    expect(calls[3].prompt).toContain('testo plan openai');
    expect(calls[4].prompt).toContain('testo work anthropic');
    expect(calls[4].prompt).toContain('login.ts');
    expect(task.cost).toBe(2.5);
    expect(task.steps!.at(-1)).toMatchObject({ status: 'done', agrees: true });
    expect(task.items.at(-1)).toMatchObject({ text: 'Tutto bene.' });
    // I due agenti usano gli stessi numeri per i passaggi: non devono sovrascriversi.
    expect(new Set(task.items.map((i) => i.id)).size).toBe(task.items.length);
  });

  it('corregge finché il controllo è d’accordo', async () => {
    const { flow, calls, task } = await play((c, n) => (c.kind === 'split' ? SOLO : c.kind === 'review' ? (n === 1 ? NO : YES) : 'ok'));
    expect(flow.slice(4)).toEqual(['openai:review', 'anthropic:fix', 'openai:review']);
    expect(calls[5].prompt).toContain('Manca un caso.');
    expect(calls[5].access).toBe('edit');
    expect(task.notices).toEqual([]);
  });

  it('dopo due controlli si ferma e lo dichiara', async () => {
    const { flow, task } = await play((c) => (c.kind === 'split' ? SOLO : c.kind === 'review' ? NO : 'ok'));
    expect(flow.slice(4)).toEqual(['openai:review', 'anthropic:fix', 'openai:review', 'anthropic:fix']);
    expect(task.notices[0]).toMatch(/Dopo 2 controlli/);
  });

  it('non controlla se nessun file è cambiato', async () => {
    expect((await play((c) => (c.kind === 'split' ? plan([]) : 'È una domanda.'), { edits: false, git: 'uguale' })).flow).toHaveLength(4);
  });

  it('in sola lettura si ferma a una risposta comune', async () => {
    const { flow, calls } = await play(() => 'ok', { config: { ...CONFIG, access: 'read' } });
    expect(flow[2]).toBe('anthropic:answer');
    expect(calls.every((c) => c.access === 'read')).toBe(true);
  });

  it('prosegue se un piano manca, si ferma se serve l’utente', async () => {
    const busy = new CouncilError(appError('overloaded', 'openai'));
    const a = await play((c) => (c.kind === 'plan' && c.provider === 'openai' ? busy : c.kind === 'review' ? YES : 'ok'));
    expect(a.error).toBeUndefined();
    expect(a.flow).toHaveLength(4);
    expect(a.task.notices[0]).toMatch(/Manca il piano di Codex/);

    const key = new CouncilError(appError('invalid_key', 'openai'));
    const b = await play((c) => (c.provider === 'openai' ? key : 'ok'));
    expect(b.error?.app.code).toBe('invalid_key');
    expect(b.flow).toHaveLength(2);
  });

  it('se il controllo non riesce tiene il lavoro e avvisa', async () => {
    const { error, task } = await play((c) => (c.kind === 'split' ? SOLO : c.kind === 'review' ? new CouncilError(appError('no_credit', 'openai')) : 'ok'));
    expect(error).toBeUndefined();
    expect(task.notices[0]).toMatch(/Codex non l’ha controllato/);
  });

  it('si interrompe senza avviare altri interventi', async () => {
    const abort = new AbortController();
    const { error, flow } = await play((c) => (c.kind === 'work' && abort.abort(), c.kind === 'split' ? SOLO : 'ok'), { abort });
    expect(error?.app.code).toBe('stopped');
    expect(flow).toHaveLength(4);
  });
});

describe('si dividono il lavoro', () => {
  const reply = (over: Partial<Record<CodeStep['kind'], Reply>> = {}) => (c: Call): Reply =>
    over[c.kind] ?? (c.kind === 'split' ? BOTH : c.kind === 'agree' || c.kind === 'review' ? YES : `testo ${c.kind} ${c.provider}`);
  const FLOW = ['anthropic:plan', 'openai:plan', 'anthropic:split', 'openai:agree', 'anthropic:work', 'openai:work', 'anthropic:join', 'openai:review'];

  it('decidono il piano, fanno ognuno la sua parte, uniscono e controllano', async () => {
    const { calls, flow, task, error, asks } = await play(reply());
    expect(error).toBeUndefined();
    expect(flow).toEqual(FLOW);
    expect(calls.map((c) => c.access)).toEqual(['read', 'read', 'read', 'read', 'edit', 'edit', 'edit', 'read']);
    expect(calls[4].prompt).toContain('Fai solo la tua parte:\n- la pagina (file: src/pagina.ts)');
    expect(calls[4].avoid).toEqual(['./server/']);
    expect(calls[5].avoid).toEqual(['src/pagina.ts']);
    expect(calls[6].prompt).toContain('testo work openai');
    expect(calls[7].prompt).toContain('testo join anthropic');
    expect(asks).toEqual([]);
    expect(task.notices).toEqual([]);
    expect(task.steps!.filter((s) => s.split).map((s) => s.kind)).toEqual(['split', 'work', 'work']);
    expect(task.items.some((i) => 'text' in i && i.text.includes('divisione'))).toBe(false);
  });

  it('lavorano davvero nello stesso momento, ma a turno se condividono un file o uno aspetta l’altro', async () => {
    const together = async (split: string) => {
      let open = 0;
      let max = 0;
      const { flow, calls } = await play(async (c) => {
        if (c.kind !== 'work') return reply({ split })(c);
        max = Math.max(max, ++open);
        await new Promise((r) => setTimeout(r, 5));
        open--;
        return `fatto ${c.provider}`;
      });
      return { max, order: flow.filter((f) => f.endsWith('work')), second: calls.filter((c) => c.kind === 'work')[1] };
    };
    expect((await together(BOTH)).max).toBe(2);
    const shared = await together(plan([['Claude', 'a', ['src']], ['Codex', 'b', ['src/b.ts']]]));
    expect(shared).toMatchObject({ max: 1, order: ['anthropic:work', 'openai:work'] });
    const waiting = await together(plan([['Claude', 'a', ['a.ts']], ['Codex', 'b', ['b.ts']]], 'Codex'));
    expect(waiting).toMatchObject({ max: 1, order: ['openai:work', 'anthropic:work'], second: { avoid: [] } });
    expect(waiting.second.prompt).toContain('fatto openai');
    expect((await together(plan([['Claude', 'a'], ['Codex', 'b', ['b.ts']]]))).max).toBe(1);
  });

  it('se l’altro non è d’accordo il piano cambia, una volta sola', async () => {
    const { flow, calls } = await play((c, n) => (c.kind === 'agree' ? NO : c.kind === 'split' && n === 2 ? SOLO : reply()(c)));
    expect(flow.slice(2)).toEqual(['anthropic:split', 'openai:agree', 'anthropic:split', 'anthropic:work', 'openai:review']);
    expect(calls[4].prompt).toContain('Manca un caso.');
  });

  it('il piano può affidare tutto all’altro', async () => {
    const { flow } = await play(reply({ split: plan([['Codex', 'tutto', ['login.ts']]]) }));
    expect(flow.slice(3)).toEqual(['openai:work', 'anthropic:review']);
  });

  it('con “Chiede prima” chiede il permesso anche per Codex', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'ask' };
    const yes = await play(reply(), { config });
    expect(yes.asks).toHaveLength(1);
    expect(yes.asks[0]).toMatchObject({ by: 'openai', detail: 'il server\n  ./server/' });
    expect(yes.calls.filter((c) => c.kind === 'work').map((c) => c.access)).toEqual(['ask', 'edit']);
    const no = await play(reply(), { config, allow: false });
    expect(no.flow.slice(4)).toEqual(['anthropic:work', 'openai:review']);
    expect(no.calls.every((c) => c.provider === 'anthropic' || c.access === 'read')).toBe(true);
    expect(no.task.notices[0]).toMatch(/fa tutto Claude Agent/);
  });

  it('se uno dei due non finisce, l’altro completa la sua parte', async () => {
    const busy = (p: Provider) => new CouncilError(appError('no_credit', p));
    const helper = await play((c) => (c.kind === 'work' && c.provider === 'openai' ? busy('openai') : reply()(c)));
    expect(helper.error).toBeUndefined();
    expect(helper.flow).toEqual(FLOW);
    expect(helper.calls[6].prompt).toMatch(/Codex non ha finito la sua parte.*\n- il server/);
    expect(helper.task.notices[0]).toMatch(/La parte di Codex la completa Claude Agent/);
    const leader = await play((c) => (c.kind === 'work' && c.provider === 'anthropic' ? busy('anthropic') : reply()(c)));
    expect(leader.flow.slice(6)).toEqual(['openai:join', 'anthropic:review']);
    const none = await play((c) => (c.kind === 'work' ? busy(c.provider) : reply()(c)));
    expect(none.error?.app.code).toBe('no_credit');
  });

  it('segnala a chi unisce i file toccati fuori dalla propria parte', async () => {
    const { calls } = await play(reply(), { edits: () => 'src/pagina.ts' });
    expect(calls[6].prompt).toContain('ha modificato anche file della tua parte (src/pagina.ts)');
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
