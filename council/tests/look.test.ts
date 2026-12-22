import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { COLORS, DEFAULT_LOOK, lookVars, parseLook, readable, SCENES, tooClose } from '@/lib/look';

const light = (hex: string) =>
  [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => {
  const [x, y] = [light(a), light(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

it('accetta solo aspetti validi', () => {
  expect(parseLook(DEFAULT_LOOK)).toEqual(DEFAULT_LOOK);
  expect(parseLook({ ...DEFAULT_LOOK, scene: '#123456', codeScene: 'nero' })).toMatchObject({ scene: '#123456' });
  for (const bad of [
    null,
    {},
    { gpt: 'red' },
    { claude: '#fff' },
    { gpt: '#56cdb3;}body{display:none' },
    { scene: 'boh' },
    { codeScene: undefined },
    { glow: 'toString' },
    { motion: 1 },
  ]) {
    expect(parseLook(bad && Object.keys(bad).length ? { ...DEFAULT_LOOK, ...bad } : bad)).toBeNull();
  }
});

it('qualsiasi colore resta leggibile in ogni ambiente', () => {
  for (const c of COLORS) expect(readable(c.hex)).toBe(c.hex);
  const any = ['#000000', '#ffffff', '#0000ff', '#ff0000', '#00ff00', '#ffff00', '#330011', '#808080'];
  for (const scene of [...SCENES.map((s) => s.id), ...any]) {
    for (const gpt of any) {
      const v = lookVars({ ...DEFAULT_LOOK, gpt }, scene);
      for (const [k, x] of Object.entries(v)) if (k !== '--glow') expect(x).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(v['--color-gpt'], v['--color-tone'])).toBeGreaterThan(6);
      expect(contrast('#c6cad3', v['--color-tone'])).toBeGreaterThan(9);
    }
  }
});

it('avvisa se i due colori si confondono', () => {
  for (const a of COLORS) for (const b of COLORS) expect(tooClose(a.hex, b.hex)).toBe(a === b);
  expect(tooClose('#000033', '#000044')).toBe(true);
});

it('salva l’aspetto, anche in un archivio creato prima', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'council-look-'));
  process.env.COUNCIL_DATA_DIR = dir;
  const old = new DatabaseSync(path.join(dir, 'council.db'));
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    demo INTEGER NOT NULL DEFAULT 0, onboarded INTEGER NOT NULL DEFAULT 0, show_metrics INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL);
    INSERT INTO users (id, email, password_hash, created_at) VALUES ('u', 'u@x.it', 'x', 1)`);
  old.close();
  const db = await import('@/server/db');
  expect(db.getUser('u')!.look).toEqual(DEFAULT_LOOK);
  const look = { ...DEFAULT_LOOK, scene: 'bosco', motion: false };
  db.updateUser('u', { look });
  expect(db.getUser('u')!.look).toEqual(look);
});
