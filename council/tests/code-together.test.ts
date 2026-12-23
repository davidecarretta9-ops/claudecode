import { describe, expect, it } from 'vitest';
import { applyCodeEvent, type Ask, type CodeConfig, type CodeEvent, type CodeTask } from '@/lib/code';
import { withoutSplit } from '@/lib/split';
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
  partner: { model: 'gpt-6.2-sol', effort: 'medium' },
};
const SWAPPED: CodeConfig = { ...CONFIG, provider: 'openai', model: 'gpt-6.2-sol', effort: 'medium', partner: { model: 'claude-opus-5-6', effort: 'high' } };

/** Simula i due agenti. `reply` decide cosa risponde ognuno. */
async function play(
  reply: (flow: string) => string | Error = (f) => `testo ${f}`,
  { config = CONFIG, allow = true, guide = true, abort = new AbortController() } = {},
) {
  const calls: (StageCall & { provider: Provider })[] = [];
  const asks: Omit<Ask, 'id'>[] = [];
  let task: CodeTask = { id: 't', sessionId: 's', prompt: 'p', config, demo: false, status: 'running', items: [], notices: [], createdAt: 0 };
  let error: unknown;
  await workTogether({
    config,
    request: 'Sistema il login',
    guide,
    signal: abort.signal,
    emit: (ev: CodeEvent) => void (task = applyCodeEvent(task, ev)),
    ask: async (q) => (asks.push(q), { allow }),
    run: async (provider, call) => {
      calls.push({ ...call, provider });
      const r = reply(`${provider}:${call.stage}`);
      call.onUsage?.({ input: 9, cacheRead: 0, cacheWrite: 0, output: 0 });
      if (r instanceof Error) throw r;
      call.emit({ type: 'item', item: { id: '1', status: 'done', kind: 'text', text: r } });
      call.emit({ type: 'usage', usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, cost: 0.5 });
    },
  }).catch((e) => (error = e));
  return { calls, asks, task, error: error as CouncilError | undefined, flow: calls.map((c) => `${c.provider}:${c.stage}`) };
}
const FLOW = ['anthropic:brief', 'openai:work'];
const fails = (who: string, code: 'no_credit' | 'overloaded' | 'internal' = 'no_credit') => (f: string) =>
  f.startsWith(who) ? new CouncilError(appError(code, who.split(':')[0] as Provider)) : `testo ${f}`;

describe('Claude decide, Codex fa', () => {
  it('Claude legge soltanto e con poco sforzo, Codex riceve la richiesta intatta e fa tutto', async () => {
    for (const config of [CONFIG, SWAPPED]) {
      const { calls, flow, task, error, asks } = await play(undefined, { config });
      expect(error).toBeUndefined();
      expect(flow).toEqual(FLOW);
      expect(calls.map((c) => [c.config.model, c.config.effort, c.config.access, !!c.fresh])).toEqual([['claude-opus-5-6', 'low', 'read', true], ['gpt-6.2-sol', 'medium', 'edit', false]]);
      expect(calls[1].prompt.startsWith('Sistema il login\n')).toBe(true);
      expect(calls[1].prompt).toContain('<indicazioni>\ntesto anthropic:brief\n</indicazioni>');
      expect([asks, task.notices]).toEqual([[], []]);
      expect(task).toMatchObject({ cost: 1, usage: { input: 2, output: 2 } });
      expect(task.steps!.every((s) => s.status === 'done' && s.usage?.input === 1 && s.talk! > 0)).toBe(true);
      // I due agenti usano gli stessi numeri per i passaggi: non devono sovrascriversi.
      expect(new Set(task.items.map((i) => i.id)).size).toBe(2);
    }
  });

  it('se non c’è nulla da decidere Claude non viene chiamato', async () => {
    const { flow, calls, task } = await play(undefined, { guide: false });
    expect(flow).toEqual(['openai:work']);
    expect(calls[0].prompt).toBe('Sistema il login');
    expect(task.notices).toEqual([]);
  });

  it('se Claude non risponde Codex lavora da solo', async () => {
    for (const code of ['no_credit', 'overloaded', 'internal'] as const) {
      const { flow, calls, task, error } = await play(fails('anthropic', code));
      expect(error).toBeUndefined();
      expect(flow).toEqual(FLOW);
      expect(calls[1].prompt).toBe('Sistema il login');
      expect(task.notices[0]).toMatch(/Codex lavora senza le indicazioni/);
    }
    expect((await play((f) => (f === FLOW[0] ? ' ' : 'fatto'))).calls[1].prompt).toBe('Sistema il login');
  });

  it('se Codex non ce la fa continua Claude, e la spesa resta contata', async () => {
    const { flow, calls, task, error } = await play(fails('openai'));
    expect(error).toBeUndefined();
    expect(flow).toEqual([...FLOW, 'anthropic:work']);
    expect(calls[2].prompt).toContain('guarda nei file cosa c’è già');
    expect(calls[2].fresh).toBeUndefined();
    expect(task.notices[0]).toMatch(/Continua Claude Agent/);
    expect(task.steps![1]).toMatchObject({ status: 'error', usage: { input: 9 } });
    expect((await play(() => new CouncilError(appError('no_credit', 'openai')))).error?.app.code).toBe('no_credit');
  });

  it('in sola lettura Codex risponde', async () => {
    const { flow, calls } = await play(undefined, { config: { ...CONFIG, access: 'read' } });
    expect(flow).toEqual(['anthropic:brief', 'openai:answer']);
    expect(calls[1].config.access).toBe('read');
  });

  it('con “Chiede prima” chiede una volta per Codex; se l’utente rifiuta lavora Claude', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'ask' };
    const yes = await play(undefined, { config });
    expect(yes.asks).toMatchObject([{ by: 'openai', detail: 'Sistema il login' }]);
    expect(yes.flow).toEqual(FLOW);
    const no = await play(undefined, { config, allow: false });
    expect(no.flow).toEqual(['anthropic:brief', 'anthropic:work']);
    expect(no.task.notices[0]).toMatch(/fa tutto Claude Agent/);
    expect((await play(undefined, { config: { ...CONFIG, access: 'auto' } })).asks).toEqual([]);
  });

  it('si interrompe senza avviare altri interventi', async () => {
    const abort = new AbortController();
    const { error, flow } = await play((f) => (abort.abort(), f), { abort });
    expect(error?.app.code).toBe('stopped');
    expect(flow).toEqual(['anthropic:brief']);
  });
});

it('nei lavori salvati il blocco della vecchia divisione non si vede', () => {
  expect(withoutSplit('Il piano.\n\n<divisione>\n{"par')).toBe('Il piano.');
});
