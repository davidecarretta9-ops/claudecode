import { describe, expect, it } from 'vitest';
import { applyCodeEvent, type CodeConfig, type CodeEvent, type CodeStep, type CodeTask } from '@/lib/code';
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
type Call = { provider: Provider; kind: CodeStep['kind']; access: string; model: string; prompt: string };
type Reply = string | Error;

/** Simula i due agenti: `reply` decide cosa risponde ognuno, `edits` se chi scrive tocca un file. */
async function play(
  reply: (c: Call, n: number) => Reply | Promise<Reply>,
  { config = CONFIG, edits = true, git = null as string | null, abort = new AbortController() } = {},
) {
  const calls: Call[] = [];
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
      ask: async () => ({ allow: true }),
      changes: async () => git,
      run: async (provider, call) => {
        const c: Call = { provider, kind: call.stage!, access: call.config.access, model: call.config.model, prompt: call.prompt };
        calls.push(c);
        const r = await reply(c, calls.filter((x) => x.kind === c.kind && x.provider === provider).length);
        if (r instanceof Error) throw r;
        if (edits && (c.kind === 'work' || c.kind === 'fix')) {
          call.emit({ type: 'item', item: { id: '1', status: 'done', kind: 'edit', files: [{ path: 'login.ts', kind: 'update', diff: '+ok' }] } });
        }
        call.emit({ type: 'item', item: { id: '2', status: 'done', kind: 'text', text: r } });
        call.emit({ type: 'usage', usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, cost: 0.5 });
      },
    });
  } catch (e) {
    error = e;
  }
  return { calls, task, error: error as CouncilError | undefined, flow: calls.map((c) => `${c.provider}:${c.kind}`) };
}
const YES = 'Tutto bene.\n\nVERDETTO: CONCORDO';
const NO = 'Manca un caso.\n\nVERDETTO: NON CONCORDO';

describe('Claude Agent e Codex insieme', () => {
  it('pianificano in due, uno scrive e l’altro controlla', async () => {
    const { calls, flow, task, error } = await play((c) => (c.kind === 'review' ? YES : `testo ${c.kind} ${c.provider}`));
    expect(error).toBeUndefined();
    expect(flow).toEqual(['anthropic:plan', 'openai:plan', 'anthropic:work', 'openai:review']);
    expect(calls.map((c) => c.access)).toEqual(['read', 'read', 'edit', 'read']);
    expect(calls[1].model).toBe('gpt-6.2-sol');
    expect(calls[2].prompt).toContain('testo plan openai');
    expect(calls[3].prompt).toContain('testo work anthropic');
    expect(calls[3].prompt).toContain('login.ts');
    expect(task.cost).toBe(2);
    expect(task.steps!.at(-1)).toMatchObject({ status: 'done', agrees: true });
    expect(task.items.at(-1)).toMatchObject({ text: 'Tutto bene.' });
    // I due agenti usano gli stessi numeri per i passaggi: non devono sovrascriversi.
    expect(new Set(task.items.map((i) => i.id)).size).toBe(task.items.length);
  });

  it('corregge finché il controllo è d’accordo', async () => {
    const { flow, calls, task } = await play((c, n) => (c.kind === 'review' ? (n === 1 ? NO : YES) : 'ok'));
    expect(flow.slice(3)).toEqual(['openai:review', 'anthropic:fix', 'openai:review']);
    expect(calls[4].prompt).toContain('Manca un caso.');
    expect(calls[4].access).toBe('edit');
    expect(task.notices).toEqual([]);
  });

  it('dopo due controlli si ferma e lo dichiara', async () => {
    const { flow, task } = await play((c) => (c.kind === 'review' ? NO : 'ok'));
    expect(flow.slice(3)).toEqual(['openai:review', 'anthropic:fix', 'openai:review', 'anthropic:fix']);
    expect(task.notices[0]).toMatch(/Dopo 2 controlli/);
  });

  it('non controlla se nessun file è cambiato', async () => {
    expect((await play(() => 'È una domanda.', { edits: false, git: 'uguale' })).flow).toHaveLength(3);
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
    const { error, task } = await play((c) => (c.kind === 'review' ? new CouncilError(appError('no_credit', 'openai')) : 'ok'));
    expect(error).toBeUndefined();
    expect(task.notices[0]).toMatch(/Codex non l’ha controllato/);
  });

  it('si interrompe senza avviare altri interventi', async () => {
    const abort = new AbortController();
    const { error, flow } = await play((c) => (c.kind === 'work' && abort.abort(), 'ok'), { abort });
    expect(error?.app.code).toBe('stopped');
    expect(flow).toHaveLength(3);
  });
});
