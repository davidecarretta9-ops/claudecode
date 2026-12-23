// Prove di regressione per Council.
// Ogni test esprime il comportamento desiderato. Nessun servizio esterno viene contattato.
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as db from '@/server/db';
import { storeKey } from '@/server/keys';
import { callerFor } from '@/server/ask';
import { startSession, continueSession, liveTask } from '@/server/code';
import { pendingChanges } from '@/server/code-access';
import { saveUpload } from '@/server/files';
import { tick } from '@/server/bots';
import { dueBots } from '@/server/db';
import type { CodeConfig } from '@/lib/code';
import { monthOf } from '@/lib/bots';

const fakes = vi.hoisted(() => ({ local: vi.fn(async (_call: { prompt: string }) => {}), cloud: vi.fn() }));
vi.mock('@/server/code-agents', () => ({ codexAgent: fakes.local, claudeAgent: fakes.local }));
vi.mock('@/server/code-demo', () => ({ demoAgent: async () => {} }));
vi.mock('@/server/cloud-agents', () => ({
  cloudLinks: async () => ({ github: {}, codex: 'ready' }),
  codexCloud: fakes.cloud, claudeCloud: vi.fn(), parseClaudeTask: vi.fn(),
}));

const root = mkdtempSync(path.join(tmpdir(), 'council-review-'));
const project = path.join(root, 'progetto');
const config: CodeConfig = { folder: project, provider: 'openai', model: 'gpt-6.2-sol', effort: 'medium', access: 'edit' };
const cloud = { ...config, folder: 'esempio/sito', cloud: { base: 'main' } };
const uid = 'utente';
beforeAll(() => {
  mkdirSync(project);
  process.env.COUNCIL_DATA_DIR = path.join(root, 'dati');
  process.env.COUNCIL_CODE_ROOT = root;
  db.createUser(uid, 'a@example.org', 'x');
  for (const p of ['openai', 'anthropic', 'github'] as const) storeKey(uid, p, 'valore-fittizio');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  db.updateUser(uid, { demo: false, source: 'api' });
});

async function completed(id: string) {
  await vi.waitFor(() => expect(liveTask(id)).toBeUndefined());
}
async function runCloud(other: boolean, failCompare: boolean, modified = false, fresh = false) {
  const deleted: string[] = [];
  let published = false;
  let compared = false;
  fakes.cloud.mockImplementation(async () => {
    published = true;
    return { id: 'reply', text: 'Fatto.\nRAMO: feature/esistente' };
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const p = decodeURIComponent(new URL(url).pathname);
    if (p.endsWith('/pulls')) return Response.json([]);
    if (p.includes('/compare/')) {
      compared = true;
      return failCompare ? new Response('', { status: 503 }) : new Response('+modifica');
    }
    if (p.endsWith('/branches')) return Response.json(['main', ...(other && !fresh ? ['feature/esistente'] : [])].map((name) => ({ name })));
    if (p.includes('/git/refs')) {
      if (init.method === 'DELETE') deleted.push(p.split('/heads/')[1]);
      return Response.json({});
    }
    const b = p.split('/branches/')[1];
    if (b === 'main' || (other ? b === 'feature/esistente' : published && b.startsWith('codex/council-'))) {
      return Response.json({ commit: { sha: b === 'main' ? 'prima' : modified && compared ? 'nuovo' : 'dopo', commit: { message: 'Test' } } });
    }
    return new Response('', { status: 404 });
  });
  const { task, session } = await startSession(uid, cloud, 'Modifica');
  await completed(task.id);
  expect(published).toBe(true);
  expect(compared).toBe(!other || fresh);
  return { deleted, saved: db.listCodeTasks(session.id, liveTask)[0] };
}

it('la pulizia risparmia i rami preesistenti indicati dal modello', async () => {
  const { deleted } = await runCloud(true, false);
  expect(deleted).not.toContain('feature/esistente');
});

it('accetta il ramo con un nome scelto da Codex se prima non esisteva', async () => {
  const { deleted, saved } = await runCloud(true, false, false, true);
  expect(saved.status).toBe('done');
  expect(saved.result).toBeTruthy();
  expect(deleted).toEqual(['feature/esistente']);
});

it('la pulizia lascia intatto anche un ramo temporaneo se il commit è cambiato', async () => {
  const { deleted, saved } = await runCloud(false, false, true);
  expect(saved.status).toBe('done');
  expect(deleted).toEqual([]);
  expect(saved.notices.join(' ')).toContain('è cambiato');
});

it('un errore di GitHub durante la consegna viene segnalato', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { saved } = await runCloud(false, true);
  expect(saved.status).toBe('error');
  expect(saved.error?.message).toContain('codex/council-');
});

it('disattivare gli abbonamenti non autorizza automaticamente le chiavi a consumo', async () => {
  vi.stubEnv('COUNCIL_OWNER', 'a@example.org');
  vi.stubEnv('COUNCIL_PLAN', 'on');
  db.updateUser(uid, { source: 'plan' });
  expect(db.getUser(uid)?.source).toBe('plan');
  vi.stubEnv('COUNCIL_PLAN', 'off');
  await expect(callerFor(uid)).rejects.toThrow(/API/);
  expect(db.getUser(uid)?.apiConfirmationRequired).toBe(true);
  db.updateUser(uid, { source: 'api' });
  await expect(callerFor(uid)).resolves.toMatchObject({ demo: false });
});

it('una sessione Code reale esclude il testo e gli allegati usati in demo', async () => {
  db.updateUser(uid, { demo: true });
  const form = new FormData();
  form.set('meta', JSON.stringify({ kind: 'file', name: 'solo-demo.txt' }));
  form.set('original', new Blob(['prova']), 'solo-demo.txt');
  const file = await saveUpload(uid, true, form);
  const { session, task } = await startSession(uid, config, 'SOLO_DEMO', [file.id]);
  await completed(task.id);
  db.updateUser(uid, { demo: false, source: 'api' });
  const next = await continueSession(uid, session, 'Richiesta reale');
  await completed(next.task.id);
  const prompt = fakes.local.mock.calls.at(-1)![0].prompt;
  expect(prompt).not.toMatch(/SOLO_DEMO|solo-demo\.txt/);
});

it('un invio respinto per lunghezza lascia riutilizzabile il file', async () => {
  db.updateUser(uid, { demo: true });
  const { session, task } = await startSession(uid, config, 'Inizia');
  await completed(task.id);
  const form = new FormData();
  form.set('meta', JSON.stringify({ kind: 'file', name: 'nuovo.txt' }));
  form.set('original', new Blob(['test']), 'nuovo.txt');
  const file = await saveUpload(uid, true, form);
  await expect(continueSession(uid, session, 'a'.repeat(200001), [file.id])).rejects.toThrow(/troppo lunga/);
  expect(db.getFile(uid, file.id)?.owner).toBeNull();
});

it('fino alla consegna il testo di un promemoria resta recuperabile dopo un riavvio', () => {
  db.updateUser(uid, { demo: true });
  const now = Date.now();
  db.insertBot(uid, {
    id: 'bot1', name: 'Prova', instructions: 'Ricorda', shape: 'disco', active: true, memory: '',
    createdAt: now, timezone: 'UTC', schedule: { kind: 'manual' }, nextCheckAt: null, monthlyLimit: 5,
    spent: 0, spentMonth: monthOf(now, 'UTC'), web: false, provider: 'openai', model: config.model, effort: 'medium',
    reminders: [{ id: 'r1', at: now - 1, text: 'RINNOVO_DOCUMENTO' }],
  });
  expect(dueBots(now)).toContain('bot1');
  tick(now);
  const saved = [db.getBot(uid, 'bot1'), db.listEntries('bot1')];
  expect(JSON.stringify(saved)).toContain('RINNOVO_DOCUMENTO');
});

it('la vista modifiche mostra anche i file in staging prima del primo commit', async () => {
  const repo = path.join(root, 'git');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '-q');
  writeFileSync(path.join(repo, 'test.txt'), 'prima versione\n');
  git('add', 'test.txt');
  expect(await pendingChanges(repo)).toContain('+prima versione');
});
