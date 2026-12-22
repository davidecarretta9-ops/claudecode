import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { compareLimits, limitOf, roomier, SHORT, WEEK, type PlanLimit } from '@/lib/limits';
import { claudeLimits, codexLimits, planUses, planWork } from '@/server/plan-limits';

const T = Date.now() + 3 * 3_600_000;
const was = (used: number, council: number, resetsAt: number | null = T): PlanLimit => ({ id: 'short', label: '5 ore', used, council, resetsAt });
const now = (used: number, resetsAt: number | null = T) => ({ id: 'short', label: '5 ore', used, resetsAt });

describe('parte di Council', () => {
  it('sale solo mentre lavora', () => {
    expect(compareLimits([], [now(40)], true)[0].council).toBe(0);
    expect(compareLimits([was(40, 2)], [now(43.4)], true)[0]).toMatchObject({ used: 43.4, council: 5.4 });
    expect(compareLimits([was(40, 2)], [now(60)], false)[0]).toMatchObject({ used: 60, council: 2 });
    expect(compareLimits([was(40, 2)], [now(41, T + 60_000)], true)[0].council).toBe(3);
  });
  it('non si attribuisce tutto se l’ora di azzeramento si sposta da sola', () => {
    const later = T + 3_600_000;
    expect(compareLimits([was(40, 2)], [now(42, later)], true)[0].council).toBe(4);
    expect(compareLimits([was(40, 2)], [now(42, later)], true, T + 1)[0].council).toBe(42); // l'ora era passata
  });
  it('riparte quando il limite si azzera e non supera mai l’usato', () => {
    const next = T + 5 * 3_600_000;
    expect(compareLimits([was(90, 50)], [now(4, next)], true)[0].council).toBe(4);
    expect(compareLimits([was(90, 50)], [now(4, next)], false)[0].council).toBe(0);
    expect(compareLimits([was(90, 50)], [now(30)], true)[0].council).toBe(30);
  });
});

describe('risposte dei programmi', () => {
  it('dice chi ha più margine, se la differenza conta', () => {
    const uses = (o: number[], a: number[]) => {
      const use = (all: number[]) => ({ at: 1, failed: false, limits: all.map((used, i) => ({ id: i ? WEEK : SHORT, label: '', used, council: 0, resetsAt: null })) });
      return { openai: use(o), anthropic: use(a) };
    };
    expect(roomier(uses([10, 20], [5, 70]))).toBe('openai');
    expect(roomier(uses([90, 20], [5, 70]))).toBe('anthropic');
    expect(roomier(uses([10, 60], [5, 70]))).toBeNull();
    expect(roomier(uses([], [5, 70]))).toBeNull();
    expect(roomier(uses([], []))).toBeNull();
  });

  it('dà un nome ai limiti', () => {
    expect(limitOf(300, 'x')).toEqual({ id: 'short', label: '5 ore' });
    expect(limitOf(10_080, 'x')).toEqual({ id: 'week', label: 'Settimana' });
    expect(limitOf(43_200, 'x')).toEqual({ id: '43200m', label: '30 giorni' });
    expect(limitOf(null, 'x')).toEqual({ id: 'x', label: 'Limite' });
  });
  it('legge Claude, con o senza limiti per modello', () => {
    const at = '2026-01-31T18:00:00Z';
    const base = { five_hour: { utilization: 12, utilization_precise: 12.4, resets_at: at }, seven_day: { utilization: 41, resets_at: null }, seven_day_opus: { utilization: 7, resets_at: at } };
    expect(claudeLimits(base)).toEqual([
      { id: 'short', label: '5 ore', used: 12.4, resetsAt: Date.parse(at) },
      { id: 'week', label: 'Settimana', used: 41, resetsAt: null },
      { id: 'week:Opus', label: 'Settimana, solo Opus', used: 7, resetsAt: Date.parse(at) },
    ]);
    expect(claudeLimits({ five_hour: { utilization: null, resets_at: null }, model_scoped: [{ display_name: 'Fable', utilization: 3, resets_at: null }] })).toMatchObject([
      { id: 'week:Fable', used: 3 },
    ]);
  });
  it('legge Codex', () => {
    expect(codexLimits({ rateLimits: { primary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: 1_800_000_000 }, secondary: null } })).toEqual([
      { id: 'week', label: 'Settimana', used: 20, resetsAt: 1_800_000_000_000 },
    ]);
    expect(codexLimits({ rateLimits: null })).toEqual([]);
  });
});

describe('letture durante un lavoro', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'council-limiti-'));
  const level = path.join(dir, 'livello');
  beforeAll(() => {
    process.env.COUNCIL_DATA_DIR = path.join(dir, 'dati');
    // Un finto Codex che risponde con la percentuale scritta nel file.
    const fake = path.join(dir, 'codex.mjs');
    writeFileSync(
      fake,
      `import fs from 'node:fs';import {createInterface} from 'node:readline';
for await (const l of createInterface({input:process.stdin})){const m=JSON.parse(l);
if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));
if(m.id===2){const n=fs.readFileSync(${JSON.stringify(level)},'utf8');console.log(JSON.stringify(n==='rotto'?{id:2,error:{message:'no'}}:{id:2,result:{rateLimits:{primary:{usedPercent:Number(n),windowDurationMins:300,resetsAt:${Math.round(T / 1000)}},secondary:null}}}))}}`,
    );
    process.env.COUNCIL_CODEX = fake;
    process.env.COUNCIL_CLAUDE = path.join(dir, 'manca');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  const openai = () => planUses().openai;

  it('misura dall’inizio alla fine, anche con più passaggi, e tiene l’ultimo dato se una lettura fallisce', async () => {
    writeFileSync(level, '30');
    const first = planWork('openai');
    await vi.waitFor(() => expect(openai().limits[0]).toMatchObject({ used: 30, council: 0 }), 5000);
    first();
    const second = planWork('openai'); // subito dopo: è lo stesso lavoro
    writeFileSync(level, '34');
    second();
    await vi.waitFor(() => expect(openai().limits[0]).toMatchObject({ used: 34, council: 4 }), { timeout: 9000, interval: 200 });

    writeFileSync(level, 'rotto');
    const third = planWork('openai');
    await vi.waitFor(() => expect(openai().failed).toBe(true), 5000);
    expect(openai().limits[0].used).toBe(34);
    third();
  }, 20_000);
});
