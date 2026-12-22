import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { missingLinks, type CloudLinks } from '@/lib/cloud';
import { parseCodeConfig, type CodeConfig, type CodeEvent, type CodeTask } from '@/lib/code';
import { parseClaudeTask } from '@/server/cloud-agents';
import { openCloud } from '@/server/code-cloud';
import { isBranch, isRepo } from '@/server/github';

vi.stubEnv('COUNCIL_DATA_DIR', mkdtempSync(path.join(tmpdir(), 'council-cloud-')));

const CONFIG: CodeConfig & { cloud: { base: string } } = {
  provider: 'anthropic',
  folder: 'io/sito',
  cloud: { base: 'main' },
  model: 'claude-sonnet-5-6',
  effort: 'medium',
  access: 'edit',
};
const TOKEN = `sk-ant-oat01-${'z'.repeat(30)}`;

describe('impostazioni del cloud', () => {
  it('legge indirizzo e token dell’attività, anche da un comando intero', () => {
    expect(parseClaudeTask(`https://api.anthropic.com/v1/claude_code/routines/trig_01Ab/fire\n${TOKEN}`)).toEqual({ id: 'trig_01Ab', token: TOKEN });
    expect(parseClaudeTask(`curl .../trig_01Ab/fire -H "Authorization: Bearer ${TOKEN}"`)).toEqual({ id: 'trig_01Ab', token: TOKEN });
    expect(() => parseClaudeTask(TOKEN)).toThrow(/indirizzo/);
    expect(() => parseClaudeTask('trig_01Ab sk-ant-api03-chiave')).toThrow(/token/);
  });

  it('accetta solo nomi che si possono scrivere in un comando', () => {
    expect(isRepo('io/sito.it')).toBe(true);
    for (const r of ['io', '../..', 'io/..', 'io/sito/altro', 'io/a b']) expect(isRepo(r)).toBe(false);
    for (const b of ['main', 'feature/login-2', 'v1.0']) expect(isBranch(b)).toBe(true);
    for (const b of ['-f', 'a b', 'a;rm', '$(x)', 'a..b', 'a/', '`x`', '']) expect(isBranch(b)).toBe(false);
  });

  it('dice cosa manca solo per chi lavora', () => {
    const links: CloudLinks = { github: null, claude: null, codex: 'other' };
    expect(missingLinks(links, ['anthropic'])).toEqual(['GitHub', 'Claude']);
    expect(missingLinks(links, ['openai'])).toEqual(['GitHub', 'ChatGPT']);
  });

  it('controlla la configurazione', () => {
    expect(parseCodeConfig(CONFIG)).toEqual(CONFIG);
    expect(parseCodeConfig({ ...CONFIG, folder: '' })).toMatch(/repository/);
    expect(parseCodeConfig({ ...CONFIG, cloud: null })).toMatch(/ramo/);
    expect(parseCodeConfig({ ...CONFIG, access: 'ask' })).toMatch(/permesso/);
    expect(parseCodeConfig({ ...CONFIG, cloud: { base: 'main', env: 'a b' } })).toMatch(/ambiente/);
  });
});

describe('lavoro nel cloud', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** GitHub e Claude finti. `deliver` riceve ramo e codice di consegna, e restituisce i commit che si vedranno uno dopo l'altro. */
  function fake(deliver: (code: string) => { sha: string; message: string }[], { merged = [] as string[], blocked = false } = {}) {
    const refs = new Map([['main', { sha: 'm0', message: 'Primo' }]]);
    const queue = new Map<string, { sha: string; message: string }[]>();
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const p = decodeURIComponent(new URL(url).pathname);
      const body = init.body ? JSON.parse(String(init.body)) : null;
      if (p.endsWith('/fire')) {
        sent.push(body.text);
        const branch = /ramo (claude\/council-[\w-]+)/.exec(body.text)![1];
        queue.set(branch, deliver(/esattamente “(.+?)”/.exec(body.text)![1]));
        return Response.json({ claude_code_session_url: 'https://claude.ai/code/session_1' });
      }
      if (p.endsWith('/pulls')) {
        const head = new URL(url).searchParams.get('head')!.slice(3);
        return Response.json(merged.includes(head) ? [{ html_url: 'x', number: 1, state: 'closed', merged_at: 'ieri' }] : []);
      }
      if (p.includes('/compare/')) return new Response(p.endsWith('m0...m0') ? '' : '+riga');
      if (p.includes('/git/refs')) {
        if (init.method === 'DELETE') refs.delete(p.split('/heads/')[1]);
        else if (blocked) return new Response('{}', { status: 422 });
        else refs.set((body.ref ?? p).split('/heads/')[1], { sha: body.sha, message: '' });
        return Response.json({});
      }
      const branch = p.split('/branches/')[1];
      const next = queue.get(branch)?.shift();
      if (next) refs.set(branch, next);
      const ref = refs.get(branch);
      return ref ? Response.json({ commit: { sha: ref.sha, commit: { message: ref.message } } }) : new Response('{}', { status: 404 });
    });
    return { refs, sent };
  }

  async function play(earlier: CodeTask[] = []) {
    vi.stubEnv('COUNCIL_CLOUD_POLL_MS', '5');
    const events: CodeEvent[] = [];
    const emit = (ev: CodeEvent) => void events.push(ev);
    const { signal } = new AbortController();
    const cloud = await openCloud({
      sessionId: 'abcdefgh-1',
      config: CONFIG,
      keys: { github: 'segreto-github', claude: { id: 'trig_1', token: TOKEN } },
      signal,
      emit,
      earlier,
    });
    await cloud.run('anthropic', { config: CONFIG, prompt: 'Cambia il saluto', signal, emit, ask: async () => ({ allow: true }) });
    const changes = await cloud.changes();
    await cloud.finish();
    return { events, changes, result: events.find((e) => e.type === 'result')?.result };
  }
  const work = (code: string) => [
    { sha: 'm1', message: 'A metà' },
    { sha: 'm2', message: `${code}\n\nFatto.\n\n# Titolo\n\nCo-Authored-By: Claude <x@y.z>` },
  ];

  it('aspetta la consegna vera, la ripulisce e lascia un ramo solo', async () => {
    const { refs, sent } = fake(work);
    const { events, changes, result } = await play();
    expect(events.findLast((e) => e.type === 'item')).toMatchObject({ item: { kind: 'text', text: 'Fatto.\n\n# Titolo' } });
    expect(changes).toBe('+riga');
    expect(result).toMatchObject({ branch: 'council/abcdefgh' });
    expect([...refs].map(([name, r]) => [name, r.sha])).toEqual([['main', 'm0'], ['council/abcdefgh', 'm2']]);
    expect(sent[0]).toContain('git fetch origin main');
    expect(sent[0]).not.toContain('segreto-github');
  });

  it('dopo una richiesta accettata riparte dal ramo principale con un ramo nuovo', async () => {
    const { sent } = fake(work, { merged: ['council/abcdefgh'] });
    const before = { prompt: 'Prima richiesta', items: [{ id: '1', status: 'done', kind: 'text', text: 'Prima risposta' }] } as unknown as CodeTask;
    expect((await play([before])).result?.branch).toBe('council/abcdefgh-2');
    expect(sent[0]).toMatch(/Prima richiesta[\s\S]*Prima risposta/);
  });

  it('se non cambia nulla non lascia rami', async () => {
    const { refs } = fake((code) => [{ sha: 'm0', message: `${code}\n\nNiente da fare.` }]);
    expect((await play()).result).toBeUndefined();
    expect([...refs.keys()]).toEqual(['main']);
  });

  it('se il ramo finale non si può aggiornare, il lavoro non va perso', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { refs } = fake(work, { blocked: true });
    const { result } = await play();
    expect(result?.branch).toMatch(/^claude\/council-/);
    expect(refs.has(result!.branch)).toBe(true);
  });
});
