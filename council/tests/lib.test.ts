import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quickModel, thrifty, consumption, DEFAULT_CONFIG, EFFORT_HINT, effortsFor, fitEffort, lightModel, MODELS, parseConfig, PROVIDERS } from '@/lib/catalog';
import { codeEfforts, parseCodeConfig } from '@/lib/code';
import { chooseWriter } from '@/lib/task';
import { parseVerdict, titleFrom } from '@/lib/turn';
import { validateCredentials } from '@/lib/validation';
import { recent } from '@/server/ask';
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
  it('prima di tutto pareggia il lavoro di oggi', () => expect(chooseWriter('auto', 'Trova il bug', { provider: 'openai', far: true }).provider).toBe('openai'));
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
  expect(parseConfig({ ...DEFAULT_CONFIG, openaiEffort: 'ultra' })).toBeNull();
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

describe('livelli di sforzo', () => {
  it('ogni modello accetta tutti e soli i suoi', () => {
    for (const p of PROVIDERS) {
      for (const m of MODELS[p]) {
        expect(effortsFor(p, m.id)).toEqual(expect.arrayContaining(['low', 'medium', 'high', 'xhigh', 'max']));
        for (const effort of codeEfforts(p, m.id)) {
          expect(EFFORT_HINT[effort]).toBeTruthy();
          expect(parseCodeConfig({ provider: p, folder: '/x', model: m.id, effort, access: 'edit' })).toMatchObject({ effort });
        }
      }
    }
    expect(effortsFor('openai', 'gpt-6-luna')).toContain('none');
    expect(effortsFor('openai', 'gpt-6.3-astra')).not.toContain('none');
    expect(effortsFor('anthropic', 'claude-haiku-5-5')).not.toContain('none');
    expect(codeEfforts('openai', 'gpt-6.3-astra')).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
    expect(codeEfforts('openai', 'gpt-6-luna')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('rifiuta un livello che il modello non ha', () => {
    expect(parseConfig({ ...DEFAULT_CONFIG, openaiEffort: 'none' })).toBeNull();
    expect(parseConfig({ ...DEFAULT_CONFIG, openaiModel: 'gpt-6-luna', openaiEffort: 'none' })).not.toBeNull();
    expect(parseConfig({ ...DEFAULT_CONFIG, openaiEffort: 'max', anthropicEffort: 'xhigh' })).not.toBeNull();
  });

  it('cambiando modello passa al livello più vicino', () => {
    expect(fitEffort(effortsFor('openai', 'gpt-6.3-astra'), 'none')).toBe('low');
    expect(fitEffort(codeEfforts('openai', 'gpt-6.2-sol'), 'persistent')).toBe('max');
    expect(fitEffort(codeEfforts('openai', 'gpt-6.1-terra'), 'ultra')).toBe('ultra');
    expect(fitEffort(effortsFor('anthropic', 'claude-opus-5-6'), 'xhigh')).toBe('xhigh');
  });
});

it('controlla con il modello equilibrato solo se quello scelto costa di più', () => {
  expect(lightModel('openai', 'gpt-6.3-astra')).toBe('gpt-6.2-sol');
  expect(lightModel('anthropic', 'claude-fable-5-2')).toBe('claude-sonnet-5-6');
  expect(lightModel('openai', 'gpt-6-luna')).toBe('gpt-6-luna');
  expect(MODELS.openai.map((m) => consumption(m, 'openai'))).toEqual(['consuma 4 volte tanto', 'consumo normale', 'consuma la metà', 'consuma pochissimo']);
});

it('manda ai modelli solo la parte recente di una conversazione', () => {
  const past = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ question: `${i}`, answer: 'x'.repeat(size) }));
  expect(recent(past(4, 10))).toHaveLength(4);
  expect(recent(past(30, 10)).map((p) => p.question)).toEqual(['25', '26', '27', '28', '29']);
  expect(recent(past(5, 5_000))).toHaveLength(2);
  // Delle risposte meno recenti resta l'inizio.
  expect(recent(past(4, 2_500)).map((p) => p.answer.length > 2_000)).toEqual([false, false, true, true]);
  // L'ultima c'è sempre, anche se è lunghissima.
  expect(recent(past(3, 90_000)).map((p) => p.question)).toEqual(['2']);
});

it('una sessione nuova non riprende i modelli e gli sforzi più costosi', () => {
  const last = { ...DEFAULT_CONFIG, openaiModel: 'gpt-6.3-astra', anthropicModel: 'claude-opus-5-6', anthropicEffort: 'max', mode: 'debate' } as const;
  expect(thrifty(last)).toEqual(DEFAULT_CONFIG);
  expect(quickModel('openai', 'gpt-6.2-sol', 'medium')).toBe('gpt-6-luna');
  expect(quickModel('openai', 'gpt-6.2-sol', 'high')).toBeNull();
  expect(quickModel('openai', 'gpt-6-luna', 'low')).toBeNull();
});
