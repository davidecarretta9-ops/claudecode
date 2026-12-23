import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyCodeEvent, clip, countLines, parseCodeConfig, soloConfig, type CodeConfig, type CodeEvent, type CodeTask } from '@/lib/code';

const CONFIG: CodeConfig = {
  provider: 'anthropic',
  folder: '/x',
  model: 'claude-sonnet-5-6',
  effort: 'medium',
  access: 'ask',
};
const TASK: CodeTask = {
  id: 't',
  sessionId: 's',
  prompt: 'p',
  config: CONFIG,
  demo: false,
  status: 'running',
  items: [],
  notices: [],
  createdAt: 0,
};
const LOCAL = new Headers({ host: 'localhost:3000' });

describe('configurazione', () => {
  it('accetta solo scelte valide', () => {
    expect(parseCodeConfig(CONFIG)).toEqual(CONFIG);
    expect(parseCodeConfig({ ...CONFIG, folder: ' ' })).toMatch(/cartella/);
    expect(parseCodeConfig({ ...CONFIG, model: 'gpt-6.2-sol' })).toMatch(/modello/);
    expect(parseCodeConfig({ ...CONFIG, access: 'tutto' })).toMatch(/permesso/);
  });

  it('non offre a Codex il permesso che non sa chiedere', () => {
    const codex = { ...CONFIG, provider: 'openai', model: 'gpt-6.2-sol' };
    expect(parseCodeConfig(codex)).toMatch(/permesso/);
    expect(parseCodeConfig({ ...codex, access: 'edit' })).toMatchObject({ provider: 'openai', access: 'edit' });
    expect(parseCodeConfig({ ...codex, access: 'auto' })).toMatchObject({ access: 'auto' });
    expect(parseCodeConfig({ ...CONFIG, access: 'auto', cloud: { base: 'main' } })).toMatch(/cloud/);
  });
});

describe('configurazione a due', () => {
  const both: CodeConfig = { ...CONFIG, partner: { model: 'gpt-6.3-astra', effort: 'ultra' } };
  it('controlla anche modello e sforzo dell’altro', () => {
    expect(parseCodeConfig(both)).toEqual(both);
    expect(parseCodeConfig({ ...both, partner: { model: 'claude-opus-5-6', effort: 'high' } })).toMatch(/Codex/);
    expect(parseCodeConfig({ ...both, partner: { model: 'gpt-6-luna', effort: 'ultra' } })).toMatch(/Codex/);
    expect(parseCodeConfig({ ...both, partner: null })).toMatch(/Codex/);
  });
  it('separa le scelte dei due', () => {
    expect(soloConfig(both, 'anthropic')).toEqual(CONFIG);
    expect(soloConfig(both, 'openai')).toEqual({ ...CONFIG, provider: 'openai', model: 'gpt-6.3-astra', effort: 'ultra' });
  });
});

describe('stato di un lavoro', () => {
  const play = (...events: CodeEvent[]) => events.reduce(applyCodeEvent, TASK);

  it('aggiorna i passaggi invece di ripeterli', () => {
    const t = play(
      { type: 'item', item: { id: 'a', status: 'running', kind: 'text', text: '' } },
      { type: 'delta', id: 'a', text: 'Ciao ' },
      { type: 'delta', id: 'a', text: 'mondo' },
      { type: 'item', item: { id: 'b', status: 'running', kind: 'command', command: 'ls', output: '' } },
      { type: 'item', item: { id: 'b', status: 'done', kind: 'command', command: 'ls', output: 'x' } },
    );
    expect(t.items).toHaveLength(2);
    expect(t.items[0]).toMatchObject({ text: 'Ciao mondo' });
    expect(t.items[1]).toMatchObject({ status: 'done', output: 'x' });
  });

  it('alla fine non lascia nulla in sospeso', () => {
    const t = play(
      { type: 'item', item: { id: 'b', status: 'running', kind: 'command', command: 'ls', output: '' } },
      { type: 'ask', ask: { id: 'q', title: '?', detail: 'ls' } },
      { type: 'end', status: 'stopped', ms: 5 },
    );
    expect(t).toMatchObject({ status: 'stopped', ms: 5 });
    expect(t.ask).toBeUndefined();
    expect(t.items[0].status).toBe('error');
  });

  it('accorcia gli output lunghi tenendo inizio e fine', () => {
    const text = clip(`inizio${'x'.repeat(50_000)}fine`, 1000);
    expect(text.length).toBeLessThan(1100);
    expect(text).toMatch(/^inizio/);
    expect(text).toMatch(/fine$/);
    expect(countLines('+a\n+b\n-c\n d')).toEqual({ added: 2, removed: 1 });
  });
});

describe('server', () => {
  let root = '';
  const first = 'utente-1';
  const second = 'utente-2';
  let access: typeof import('@/server/code-access');
  let code: typeof import('@/server/code');
  let db: typeof import('@/server/db');

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'council-codice-')));
    process.env.COUNCIL_CODE_ROOT = root;
    process.env.COUNCIL_DATA_DIR = path.join(root, '.dati');
    for (const d of ['sito', 'sito/dentro', '.ssh', 'Library', 'senza-git']) mkdirSync(path.join(root, d), { recursive: true });
    symlinkSync('/etc', path.join(root, 'porta'));
    db = await import('@/server/db');
    access = await import('@/server/code-access');
    code = await import('@/server/code');
    db.createUser(first, 'prima@esempio.it', 'x');
    db.createUser(second, 'seconda@esempio.it', 'x');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('è riservata al proprietario, dal computer stesso', () => {
    expect(access.codeBlocked(first, LOCAL)).toBeNull();
    expect(access.codeBlocked(second, LOCAL)).toMatch(/p…@esempio\.it/);
    for (const host of ['192.168.1.5:3000', 'localhost.esempio.it', 'council.esempio.it']) {
      expect(access.codeBlocked(first, new Headers({ host }))).toMatch(/localhost/);
    }
    expect(access.codeBlocked(first, new Headers({ host: 'localhost', 'x-forwarded-host': 'council.it' }))).not.toBeNull();
    expect(access.codeBlocked(first, new Headers())).not.toBeNull();
  });

  it('rispetta le impostazioni di chi gestisce il server', () => {
    vi.stubEnv('COUNCIL_OWNER', 'Seconda@esempio.it');
    expect(access.codeBlocked(second, LOCAL)).toBeNull();
    expect(access.codeBlocked(first, LOCAL)).not.toBeNull();
    vi.stubEnv('COUNCIL_CODE', 'on');
    expect(access.codeBlocked(second, new Headers({ host: 'vpn.interna' }))).toBeNull();
    vi.stubEnv('COUNCIL_CODE', 'off');
    expect(access.codeBlocked(second, LOCAL)).toMatch(/disattivata/);
  });

  it('lavora solo in cartelle adatte', async () => {
    expect(access.workFolder(path.join(root, 'sito'))).toBe(path.join(root, 'sito'));
    for (const bad of [root, '/etc', `${root}/sito/../..`, `${root}/.ssh`, `${root}/Library`, `${root}/porta`, `${root}/manca`]) {
      expect(() => access.workFolder(bad), bad).toThrow();
    }
    const list = await access.browse(null);
    expect(list).toMatchObject({ parent: null, usable: false });
    expect(list.folders).toEqual(['senza-git', 'sito']);
  });

  it('mostra le modifiche con Git, compresi i file nuovi', async () => {
    const dir = path.join(root, 'sito');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: dir });
    git('init', '-q');
    writeFileSync(path.join(dir, 'a.txt'), 'uno\n');
    expect(await access.pendingChanges(dir)).toContain('+uno');
    git('add', '.');
    git('commit', '-qm', 'a');
    expect(await access.pendingChanges(dir)).toBe('');
    writeFileSync(path.join(dir, 'a.txt'), 'due\n');
    writeFileSync(path.join(dir, 'perché.txt'), 'nuovo\n');
    // Una cartella non fidata non deve poter avviare programmi tramite la configurazione di Git.
    git('config', 'core.fsmonitor', `touch ${root}/avviato; false`);
    git('config', 'diff.external', `touch ${root}/avviato`);
    const diff = await access.pendingChanges(dir);
    expect(diff).toMatch(/-uno\n\+due/);
    expect(diff).toMatch(/perché\.txt[\s\S]*\+nuovo/);
    expect(existsSync(path.join(root, 'avviato'))).toBe(false);
    mkdirSync(path.join(root, 'senza-git', '.git'), { recursive: true }); // vuota: non è un progetto Git
    expect(await access.pendingChanges(path.join(root, 'senza-git'))).toBeNull();
  });

  it('passa agli agenti solo le variabili necessarie', async () => {
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'segreto');
    vi.stubEnv('COUNCIL_SECRET', 'segreto');
    const { agentEnv } = await import('@/server/agent-env');
    const { bareCommand } = await import('@/server/code-agents');
    const env = agentEnv({ ANTHROPIC_API_KEY: 'chiave' });
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.ANTHROPIC_API_KEY).toBe('chiave');
    expect(JSON.stringify(env)).not.toContain('segreto');
    expect(bareCommand(`/bin/zsh -lc 'npm test'`)).toBe('npm test');
    expect(bareCommand(`/bin/bash -lc "echo \\"a\\""`)).toBe('echo "a"');
    expect(bareCommand('npm test')).toBe('npm test');
  });

  it('senza chiave spiega cosa manca e non crea sessioni', async () => {
    const config = { ...CONFIG, folder: path.join(root, 'sito') };
    await expect(code.startSession(first, config, 'Ciao')).rejects.toThrow(/chiave API di Anthropic/);
    expect(db.listCodeSessions(first)).toEqual([]);
  });

  it('se il testo non va bene l’allegato resta disponibile per riprovare', async () => {
    const { saveUpload } = await import('@/server/files');
    db.updateUser(first, { demo: true });
    const form = new FormData();
    form.set('meta', JSON.stringify({ kind: 'file', name: 'n.txt', size: 4 }));
    form.append('original', new Blob([Buffer.from('ciao')]));
    const file = await saveUpload(first, true, form);
    const config = { ...CONFIG, folder: path.join(root, 'sito') };
    await expect(code.startSession(first, config, 'x'.repeat(1_000_000), [file.id])).rejects.toThrow(/troppo lunga/);
    expect(db.getFile(first, file.id)).toMatchObject({ owner: null });
    expect(db.listCodeSessions(first)).toEqual([]);
  });

  it('chiede il permesso, rispetta il rifiuto e salva il risultato', async () => {
    db.updateUser(first, { demo: true });
    const { session, task } = await code.startSession(first, { ...CONFIG, folder: path.join(root, 'sito') }, 'Cambia il saluto');
    await expect(code.continueSession(first, session, 'altro')).rejects.toThrow(/ancora lavorando/);
    await vi.waitFor(() => expect(code.liveTask(task.id)?.ask).toBeDefined(), 8000);
    expect(code.codeSummaries(first)[0]).toMatchObject({ runningId: task.id, asking: true });
    expect(code.answerTask(task.id, 'altra-richiesta', { allow: true })).toBe(false);
    expect(code.answerTask(task.id, code.liveTask(task.id)!.ask!.id, { allow: false })).toBe(true);
    await vi.waitFor(() => expect(code.liveTask(task.id)).toBeUndefined(), 8000);
    const [saved] = db.listCodeTasks(session.id, code.liveTask);
    expect(saved).toMatchObject({ status: 'done', demo: true });
    expect(saved.items.some((i) => i.kind === 'edit')).toBe(false);
  }, 20_000);

  it('non chiede nulla se fa tutto da solo', async () => {
    const folder = path.join(root, 'sito');
    const alone = await code.startSession(first, { ...CONFIG, access: 'auto', folder }, 'Cambia il saluto');
    let asked = 0;
    code.followTask(alone.task.id, (ev) => void (asked += Number(ev.type === 'ask')));
    await vi.waitFor(() => expect(code.liveTask(alone.task.id)).toBeUndefined(), 15_000);
    expect(asked).toBe(0);
    expect(db.listCodeTasks(alone.session.id, code.liveTask)[0].items.some((i) => i.kind === 'edit')).toBe(true);
  }, 20_000);

  it('si interrompe anche mentre aspetta un permesso', async () => {
    const { session, task } = await code.startSession(first, { ...CONFIG, folder: path.join(root, 'sito') }, 'Ancora');
    await vi.waitFor(() => expect(code.liveTask(task.id)?.ask).toBeDefined(), 8000);
    code.stopTask(task.id);
    await vi.waitFor(() => expect(code.liveTask(task.id)).toBeUndefined());
    expect(db.listCodeTasks(session.id, code.liveTask)[0]).toMatchObject({ status: 'stopped' });
    expect(() => code.configureSession(session, { config: { ...session.config, folder: root } })).toThrow(/nuova sessione/);
    code.removeSession(session.id);
    expect(db.getCodeSession(first, session.id)).toBeNull();
  }, 15_000);

  it('ricorda le conversazioni dei due agenti, anche delle sessioni di prima', () => {
    const session = { id: 'mem', title: 't', config: CONFIG, createdAt: 1, updatedAt: 1 };
    db.insertCodeSession(first, session);
    expect(db.getAgentMemories('mem')).toEqual({});
    db.setAgentMemory('mem', 'anthropic', { id: 'c' });
    db.setAgentMemory('mem', 'openai', { id: 'x' });
    db.setAgentMemory('mem', 'anthropic', null);
    expect(db.getAgentMemories('mem')).toEqual({ openai: { id: 'x' } });
  });

  it('a chi non c’era racconta cosa è successo nella sessione', () => {
    const done = (prompt: string, provider: 'openai' | 'anthropic') =>
      ({ prompt, config: CONFIG, items: [], steps: [{ id: 'brief', kind: 'brief', provider: 'anthropic' }, { id: 'p1', kind: 'work', provider }] }) as unknown as CodeTask;
    const past = [done('uno', 'anthropic'), done('due', 'openai')];
    expect(code.missedBy(past, 'openai', true)).toBe('');
    expect(code.missedBy(past, 'anthropic', true)).toMatch(/^Richiesta: due/);
    expect(code.missedBy(past, 'openai', false)).toMatch(/Richiesta: uno[\s\S]*Richiesta: due/);
  });

  it('in demo lavora a due dall’inizio alla fine', async () => {
    const config: CodeConfig = { ...CONFIG, access: 'edit', folder: path.join(root, 'sito'), partner: { model: 'gpt-6.2-sol', effort: 'low' } };
    const { session, task } = await code.startSession(first, config, 'Cambia il saluto');
    await vi.waitFor(() => expect(code.liveTask(task.id)).toBeUndefined(), 25_000);
    const [saved] = db.listCodeTasks(session.id, code.liveTask);
    expect(saved).toMatchObject({ status: 'done', notices: [] });
    expect(saved.steps!.map((s) => s.kind)).toEqual(['brief', 'agree', 'work', 'work', 'join']);
    expect(saved.steps!.at(-1)).toMatchObject({ provider: 'openai', status: 'done' });
    expect(saved.steps![0].split?.parts).toHaveLength(2);
    const swapped: CodeConfig = { ...config, provider: 'openai', model: 'gpt-6.2-sol', partner: { model: 'claude-sonnet-5-6', effort: 'low' } };
    expect(code.configureSession(session, { config: swapped }).config.provider).toBe('openai');
    expect(() => code.configureSession(session, { config: { ...config, partner: undefined } })).toThrow(/nuova sessione/);
  }, 30_000);
});
