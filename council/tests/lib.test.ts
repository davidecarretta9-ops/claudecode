import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, parseConfig } from '@/lib/catalog';
import { chooseWriter } from '@/lib/task';
import { parseVerdict, titleFrom } from '@/lib/turn';
import { validateCredentials } from '@/lib/validation';
import { checkPassword, decrypt, encrypt, hashPassword } from '@/server/crypto';
import { keyFormatError } from '@/server/keys';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'council-'));
  process.env.COUNCIL_DATA_DIR = dir;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('verdetto', () => {
  it.each([
    ['ok\n\nVERDETTO: CONCORDO', 'ok', true],
    ['no\nVERDETTO: NON CONCORDO', 'no', false],
    ['ok\n**VERDETTO: CONCORDO**\n', 'ok', true],
    ['ok\n**Verdetto:** non concordo.', 'ok', false],
    ['nessuna riga finale', 'nessuna riga finale', false],
    ['VERDETTO: CONCORDO, ma poi continua', 'VERDETTO: CONCORDO, ma poi continua', false],
  ])('%j', (input, text, agrees) => expect(parseVerdict(input)).toEqual({ text, agrees }));
});

describe('scelta automatica di chi redige', () => {
  it.each([
    ['Trova il bug in questa funzione Python', 'anthropic'],
    ['Calcola la probabilità di due sei con tre dadi', 'openai'],
    ['Riscrivi questa email con un tono più formale', 'anthropic'],
    ['Quali sono le priorità della roadmap?', 'openai'],
    ['Perché il cielo è blu?', 'anthropic'],
  ])('%s', (q, p) => expect(chooseWriter('auto', q).provider).toBe(p));
  it('rispetta la scelta esplicita', () => expect(chooseWriter('openai', 'bug nel codice').provider).toBe('openai'));
});

it('accorcia i titoli senza spezzare le parole', () => {
  expect(titleFrom('## Ciao **mondo**\n')).toBe('Ciao mondo');
  const t = titleFrom('Una domanda molto lunga che supera di sicuro i sessanta caratteri previsti');
  expect(t.length).toBeLessThanOrEqual(61);
  expect(t).toMatch(/ \S+…$/);
});

it('rifiuta configurazioni inventate', () => {
  expect(parseConfig(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
  expect(parseConfig({ ...DEFAULT_CONFIG, openaiModel: 'x' })).toBeNull();
  expect(parseConfig({ ...DEFAULT_CONFIG, openaiEffort: 'max' })).toBeNull();
  expect(parseConfig(null)).toBeNull();
});

it('valida email e password', () => {
  expect(validateCredentials('a@b.it', '12345678')).toEqual({});
  expect(validateCredentials('a@b', '123')).toHaveProperty('email');
  expect(validateCredentials('a@b', '123')).toHaveProperty('password');
});

it('riconosce le chiavi scambiate', () => {
  expect(keyFormatError('openai', 'sk-ant-api03-aaaaaaaaaaaaaaaaaaaa')).toContain('Anthropic');
  expect(keyFormatError('anthropic', 'sk-proj-aaaaaaaaaaaaaaaaaaaa')).toContain('OpenAI');
  expect(keyFormatError('openai', 'sk-proj-aaaaaaaaaaaaaaaaaaaa')).toBeNull();
  expect(keyFormatError('anthropic', 'sk-ant-api03-aaaaaaaaaaaaaaaaaaaa')).toBeNull();
});

it('cifra le chiavi e le lega al proprietario', () => {
  const secret = encrypt('sk-segreta', 'utente1:openai');
  expect(secret).not.toContain('segreta');
  expect(decrypt(secret, 'utente1:openai')).toBe('sk-segreta');
  expect(() => decrypt(secret, 'utente2:openai')).toThrow();
});

it('controlla le password', async () => {
  const h = await hashPassword('password lunga');
  expect(await checkPassword('password lunga', h)).toBe(true);
  expect(await checkPassword('altra password', h)).toBe(false);
});
