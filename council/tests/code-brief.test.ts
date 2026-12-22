import { describe, expect, it } from 'vitest';
import { applyCodeEvent, type CodeConfig, type CodeEvent, type CodeTask } from '@/lib/code';
import type { StageCall } from '@/server/code-agents';
import { prepareBrief } from '@/server/code-brief';
import { appError, CouncilError } from '@/server/errors';

const CONFIG: CodeConfig = { provider: 'openai', folder: '/x', model: 'gpt-6.2-sol', effort: 'ultra', access: 'edit' };

async function play(reply: string | Error, config = CONFIG, abort = new AbortController()) {
  let call: StageCall | undefined;
  let task: CodeTask = { id: 't', sessionId: 's', prompt: 'p', config, demo: false, status: 'running', items: [], notices: [], createdAt: 0 };
  const done = prepareBrief({
    config,
    request: 'Sistema il login',
    signal: abort.signal,
    ask: async () => ({ allow: true }),
    emit: (ev: CodeEvent) => void (task = applyCodeEvent(task, ev)),
    run: async (c) => {
      call = c;
      c.emit({ type: 'usage', usage: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 }, cost: 0.5 });
      if (reply instanceof Error) throw reply;
      c.emit({ type: 'item', item: { id: '1', status: 'done', kind: 'text', text: reply } });
    },
  });
  const result = await done.catch((e: CouncilError) => e);
  return { result, call: call!, task, brief: result as Awaited<typeof done> };
}

describe('preparazione del prompt', () => {
  it('guarda senza modificare e consegna il prompt insieme alle parole dell’utente', async () => {
    const { brief, call, task } = await play('**Obiettivo:** login funzionante');
    expect(call).toMatchObject({ stage: 'brief', config: { access: 'read', effort: 'low' } });
    expect(call.prompt).toContain('Sistema il login');
    expect(brief.prompt).toMatch(/^\*\*Obiettivo:\*\* login funzionante[\s\S]*Sistema il login[\s\S]*valgono le parole dell’utente/);
    expect(brief.cost).toBe(0.5);
    expect(task.steps).toMatchObject([{ kind: 'brief', status: 'done', effort: 'low' }]);
    expect(brief.by).toBe('openai');
    expect(call.prompt).not.toContain('<divisione>');
    expect(task.items[0]).toMatchObject({ id: 'brief/1', step: 'brief' });
    expect(task.cost).toBe(0.5);
  });

  it('lascia lo sforzo basso com’è e lo dice se si può solo leggere', async () => {
    const { call } = await play('ok', { ...CONFIG, effort: 'low', access: 'read' });
    expect(call.config.effort).toBe('low');
    expect(call.prompt).toContain('potrà solo leggere');
  });

  it('se sono in due decide anche chi fa cosa, senza un altro giro', async () => {
    const both: CodeConfig = { ...CONFIG, partner: { model: 'claude-sonnet-5-6', effort: 'low' } };
    const block = '<divisione>\n{"parti":[{"chi":"Claude","cosa":"tutto","file":["/x/a.ts"]}],"prima":null,"controllo":false}\n</divisione>';
    const { brief, call, task } = await play(`Il prompt.\n\n${block}`, both);
    expect(call.prompt).toContain('decidi come dividervi il lavoro');
    expect(brief.split).toEqual({ parts: [{ provider: 'anthropic', title: 'tutto', files: ['a.ts'] }], check: false });
    expect(brief.prompt).not.toContain('divisione');
    expect(task.items[0]).toMatchObject({ text: 'Il prompt.' });
    expect(task.steps![0].split).toEqual(brief.split);
    expect((await play('ok', { ...both, access: 'read' })).call.prompt).toContain('Rispondete insieme: Claude Agent studia una parte');
  });

  it('se non riesce usa la richiesta originale, ma conta la spesa', async () => {
    for (const r of [new CouncilError(appError('overloaded', 'openai')), ' ']) {
      const { brief, task } = await play(r);
      expect(brief).toMatchObject({ prompt: 'Sistema il login', cost: 0.5 });
      expect(task.notices[0]).toMatch(/si lavora con la tua richiesta/);
      expect(task.steps![0].status).toBe('error');
    }
  });

  it('si ferma se serve l’utente, se l’agente non parte o se viene interrotto', async () => {
    for (const code of ['invalid_key', 'internal'] as const) {
      const { result, task } = await play(new CouncilError(appError(code, 'openai')));
      expect((result as unknown as CouncilError).app.code).toBe(code);
      expect(task.notices).toEqual([]);
    }
    const abort = new AbortController();
    abort.abort();
    expect(((await play('ok', CONFIG, abort)).result as unknown as CouncilError).app.code).toBe('stopped');
  });
});
