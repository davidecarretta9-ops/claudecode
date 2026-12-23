import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { behindOf, NO_USE, shareRule, spentTable, tokensOf, usageOf } from '@/lib/tokens';
import { follow } from '@/server/follow';
import type { Provider, Usage } from '@/lib/types';
import { claudeSpent } from '@/server/code-agents';
import * as db from '@/server/db';
import { claudeCounter, metered, openMeter, watchCodex, workingNow } from '@/server/meter';

const use = (input: number, output: number, cacheRead = 0, cacheWrite = 0): Usage => ({ input, cacheRead, cacheWrite, output });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  process.env.COUNCIL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'council-token-'));
  for (const id of ['u1', 'u2']) db.createUser(id, `${id}@esempio.it`, 'x');
});
const today = (user: string, p: Provider) => usageOf(db.tokenReport(user, null).periods.today, p);

describe('contatore', () => {
  it('salva mentre il lavoro è in corso e non conta due volte', async () => {
    const m = openMeter({ userId: 'u1', area: 'chat', ref: 'c1' }, 'anthropic');
    expect(workingNow('u1')).toEqual({ openai: 0, anthropic: 1 });
    m.set(use(100, 5));
    m.set(use(100, 30));
    await wait(500);
    expect(today('u1', 'anthropic')).toEqual(use(100, 30));
    m.set(use(100, 22)); // la stima era alta: il numero vero la corregge
    m.close();
    m.close();
    m.set(use(900, 900));
    expect(today('u1', 'anthropic')).toEqual(use(100, 22));
    expect(workingNow('u1')).toEqual({ openai: 0, anthropic: 0 });
  });

  it('tiene separati provider, zone, conversazioni e account', () => {
    const add = (userId: string, area: 'chat' | 'bot' | 'code', ref: string, p: Provider, u: Usage) => {
      const m = openMeter({ userId, area, ref }, p);
      m.set(u);
      m.close();
    };
    add('u2', 'chat', 'a', 'openai', use(10, 1));
    add('u2', 'chat', 'a', 'anthropic', use(20, 2, 5));
    add('u2', 'code', 'b', 'openai', use(1000, 100));
    const r = db.tokenReport('u2', 'a');
    expect(r.here).toEqual({ id: 'a', use: { openai: 11, anthropic: 27 } });
    expect(tokensOf(r.periods.week.openai.code!)).toBe(1100);
    expect(r.periods.month.anthropic.bot).toBeUndefined();
    expect(db.tokenReport('u1', 'a').here).toEqual({ id: 'a', use: { openai: 0, anthropic: 0 } });
  });

  it('una chiamata interrotta conta ciò che ha già usato', async () => {
    const before = tokensOf(today('u1', 'openai'));
    const call = metered({ userId: 'u1', area: 'bot', ref: 'b1' }, async (req: { provider: Provider; onUsage?: (u: Usage) => void }): Promise<{ usage: Usage }> => {
      req.onUsage?.(use(40, 2));
      throw new Error('fermato');
    });
    await expect(call({ provider: 'openai' })).rejects.toThrow('fermato');
    expect(tokensOf(today('u1', 'openai')) - before).toBe(42);
    expect(workingNow('u1').openai).toBe(0);
  });

  it('conta solo i giorni del periodo', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 86_400_000 });
    db.addTokens({ userId: 'u2', area: 'chat', ref: 'vecchia', provider: 'openai' }, use(500, 0));
    vi.useRealTimers();
    const { periods, here } = db.tokenReport('u2', 'vecchia');
    expect(tokensOf(usageOf(periods.month, 'openai')) - tokensOf(usageOf(periods.week, 'openai'))).toBe(500);
    expect(here?.use.openai).toBe(500);
  });
});

describe('Claude in diretta', () => {
  type Ev = Parameters<ReturnType<typeof claudeCounter>['event']>[0];
  const start = (input: number) => ({ type: 'message_start', message: { id: 'm', usage: { input_tokens: input, output_tokens: 1 } } }) as unknown as Ev;
  const text = (n: number) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x'.repeat(n) } }) as unknown as Ev;
  const end = (output: number) => ({ type: 'message_delta', delta: {}, usage: { output_tokens: output } }) as unknown as Ev;

  it('stima mentre scrive, poi usa il numero vero, e somma messaggi e aiutanti', () => {
    const seen: number[] = [];
    const c = claudeCounter((u) => seen.push(tokensOf(u)));
    c.event(start(100));
    for (let i = 0; i < 40; i++) c.event(text(2));
    expect(c.total()).toEqual(use(100, 20)); // 80 caratteri, anche se arrivano a pezzetti
    c.event(end(18));
    c.event(start(200));
    c.event(start(50), 'aiutante');
    c.event(end(7), 'aiutante');
    c.event(end(9));
    expect(c.total()).toEqual(use(350, 34));
    expect(seen.length).toBeGreaterThan(40);
  });
});

describe('Claude che riprende una conversazione', () => {
  const result = (input: number, output: number, cost: number) =>
    ({ total_cost_usd: cost, modelUsage: { m: { inputTokens: input, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } }) as unknown as Parameters<typeof claudeSpent>[1];

  it('conta solo il lavoro di adesso', () => {
    expect(claudeSpent('claude-opus-5-6', result(100, 20, 1), null, NO_USE)).toMatchObject({ usage: use(100, 20), cost: 1 });
    const next = claudeSpent('claude-opus-5-6', result(300, 50, 3), { id: 's', counted: use(100, 20), cost: 1 }, NO_USE);
    expect(next).toEqual({ usage: use(200, 30), cost: 2, total: use(300, 50) });
  });

  it('se non sa quanto era già contato si fida di ciò che ha visto', () => {
    expect(claudeSpent('claude-opus-5-6', result(300, 50, 3), { id: 's' }, use(80, 8)).usage).toEqual(use(80, 8));
    expect(claudeSpent('claude-opus-5-6', result(10, 5, 3), { id: 's', counted: use(100, 20), cost: 1 }, use(10, 5)).usage).toEqual(use(10, 5));
  });
});

describe('Codex in diretta', () => {
  const line = (input: number, output: number) =>
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: 40, cache_write_input_tokens: 0, output_tokens: output } } },
    });

  it('legge il totale dal diario mentre cresce, anche se una riga arriva a metà', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'council-codex-'));
    const dir = path.join(root, '2026/01/31');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'rollout-2026-01-31T10-00-00-abc.jsonl');
    writeFileSync(file, `{"type":"altro"}\n${line(100, 10)}\n`);
    const seen: Usage[] = [];
    const stop = watchCodex(root, 'abc', (u) => seen.push(u));
    await vi.waitFor(() => expect(seen).toEqual([use(60, 10, 40)]));
    const next = `${line(300, 30)}\n`;
    appendFileSync(file, next.slice(0, 50));
    await wait(800);
    expect(seen).toHaveLength(1);
    appendFileSync(file, next.slice(50));
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(use(260, 30, 40)), 2000);
    stop();
  });
});

describe('lavoro in parti uguali', () => {
  it('dà la parte più grande a chi oggi ha usato meno token', () => {
    expect(behindOf({ openai: 256_951, anthropic: 499_315 })).toEqual({ provider: 'openai', far: true });
    expect(behindOf({ openai: 120_000, anthropic: 100_000 })).toEqual({ provider: 'anthropic', far: false });
    expect(behindOf({ openai: 100_000, anthropic: 105_000 })).toBeNull();
    expect(behindOf({ openai: 0, anthropic: 5_000 })).toBeNull();
    const names = { openai: 'Codex', anthropic: 'Claude Agent' };
    expect(shareRule({ provider: 'openai', far: true }, names)).toMatch(/Oggi Codex ha lavorato molto meno.*circa il doppio/);
    expect(shareRule(null, names)).toMatch(/pesare uguale/);
  });
});

describe('dove vanno i token', () => {
  const use = (input: number, cacheRead = 0) => ({ input, cacheRead, cacheWrite: 0, output: 1 });

  it('separa il mettersi d’accordo dal lavoro', () => {
    const table = spentTable([
      { purpose: 'talk', usage: use(10), talk: 5 },
      { purpose: 'work', usage: use(100, 40), talk: 2 },
      { purpose: 'work', usage: use(50), talk: 3 },
      { purpose: 'join' },
    ]);
    expect(table).toEqual({
      rows: [{ purpose: 'talk', usage: use(10) }, { purpose: 'work', usage: { ...use(150, 40), output: 2 } }],
      total: { ...use(160, 40), output: 3 },
      talk: 10,
    });
    expect(spentTable([{ purpose: 'work' }, { purpose: 'talk', usage: NO_USE }])).toBeNull();
  });

  it('segue ogni conteggio ma avvisa solo ogni tanto', () => {
    const seen: number[] = [];
    const f = follow((u) => seen.push(u.input));
    f.set(use(1));
    f.set(use(2));
    expect(seen).toEqual([1]);
    expect(f.usage!.input).toBe(2);
  });
});
