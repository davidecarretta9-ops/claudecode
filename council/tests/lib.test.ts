import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFrom, consumption, DEFAULT_CONFIG, EFFORT_HINT, effortsFor, fitEffort, MODELS, parseConfig, PROVIDERS } from '@/lib/catalog';
import { codeEfforts, parseCodeConfig } from '@/lib/code';
import { isSimple, needsGuide } from '@/lib/task';
import { titleFrom } from '@/lib/turn';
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

describe('richieste senza nulla da decidere', () => {
  it.each(['ciao', 'Grazie mille!', 'ok, procedi', 'Perfetto 👍', 'sì', 'Ricordami venerdì alle 9 di chiamare Anna'])('%s', (q) => expect(isSimple(q)).toBe(true));
  it.each(['', 'ciao, mi scrivi una lettera?', 'Trova il bug', 'ok ma cambia il titolo', 'sicurezza', 'okapi'])('non %s', (q) => expect(isSimple(q)).toBe(false));
});

it('Claude decide alla prima richiesta, poi solo se richiamato', () => {
  const chat = [{ status: 'done', steps: [{ role: 'split', status: 'done' }] }];
  expect(needsGuide('Trova il bug', 0, [])).toBe(true);
  expect(needsGuide('ciao', 0, [])).toBe(false);
  expect(needsGuide('ciao', 1, [])).toBe(true);
  expect(needsGuide('Trova il bug', 1, chat)).toBe(false);
  expect(needsGuide('Trova il bug', 0, [{ status: 'done', steps: [{ kind: 'brief', status: 'done' }] }])).toBe(false);
  // Se non è andata a buon fine, o se finora erano solo saluti, tocca ancora a lui.
  expect(needsGuide('Trova il bug', 0, [{ ...chat[0], status: 'error' }, { status: 'done', steps: [] }])).toBe(true);
  expect(needsGuide('Trova il bug', 0, chat, true)).toBe(true);
  expect(needsGuide('Trova il bug', 0, [], false)).toBe(false);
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

it('dice quanto consuma un modello rispetto a quello equilibrato', () => {
  expect(MODELS.openai.map((m) => consumption(m, 'openai'))).toEqual(['consuma 4 volte tanto', 'consumo normale', 'consuma la metà', 'consuma pochissimo']);
});

it('manda ai modelli solo la parte recente di una conversazione', () => {
  const past = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ question: `${i}`, answer: 'x'.repeat(size) }));
  expect(recent(past(4, 10))).toHaveLength(4);
  expect(recent(past(300, 10))).toHaveLength(300);
  // Quelle che restano arrivano intere.
  expect(recent(past(20, 50_000)).map((p) => p.answer.length)).toEqual(Array(7).fill(50_000));
  // L'ultima c'è sempre, anche se è lunghissima.
  expect(recent(past(3, 500_000)).map((p) => p.question)).toEqual(['2']);
});

it('una sessione nuova riprende i modelli scelti, con uno sforzo almeno medio', () => {
  const last = { ...DEFAULT_CONFIG, openaiModel: 'gpt-6.3-astra', openaiEffort: 'low', anthropicModel: 'claude-opus-5-6', anthropicEffort: 'max', mode: 'debate' } as const;
  expect(startFrom(last)).toEqual({ ...last, openaiEffort: 'medium' });
});
