import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CouncilError } from '@/server/errors';

// Programmi finti al posto di Claude Code e Codex: i test non devono usare accessi veri.
const dir = mkdtempSync(path.join(tmpdir(), 'council-plan-'));
vi.stubEnv('COUNCIL_DATA_DIR', path.join(dir, 'dati'));

const { flatten, pdfText, planCaller, takeSources } = await import('@/server/plan-callers');
const { assertPlan, claudeState, codeFrom, planError, planLinks } = await import('@/server/plan-programs');
const db = await import('@/server/db');

const fake = (name: string, code: string) => {
  const file = path.join(dir, name);
  writeFileSync(file, code);
  return file;
};
const CLAUDE_OK = `console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' }))`;

/** Un Codex che registra ciò che riceve e risponde con gli eventi indicati. */
const codex = (events: unknown[], login = 'Logged in using ChatGPT') =>
  fake(
    'codex.mjs',
    `import { appendFileSync, readFileSync, existsSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log('{"models":[{"slug":"gpt-6.2-sol","tool_mode":"code_mode_only","shell_type":"x"}]}'); process.exit(0); }
if (args[0] === 'login') { console.log(${JSON.stringify(login)}); process.exit(${/^Logged/.test(login) ? 0 : 1}); }
const images = args.filter((a) => a.startsWith('--image=')).map((a) => existsSync(a.slice(8)));
const own = args.find((a) => a.startsWith('model_instructions_file='));
const instructions = own && readFileSync(JSON.parse(own.slice(own.indexOf('=') + 1)), 'utf8');
appendFileSync(${JSON.stringify(path.join(dir, 'visto.jsonl'))}, JSON.stringify({ args, instructions, images, env: Object.keys(process.env), prompt: readFileSync(0, 'utf8') }) + '\\n');
for (const e of ${JSON.stringify(events)}) console.log(JSON.stringify(e));`,
  );
const lastCall = () => JSON.parse(readFileSync(path.join(dir, 'visto.jsonl'), 'utf8').trim().split('\n').at(-1)!);
const usage = { input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 10, output_tokens: 5, reasoning_output_tokens: 0 };
const said = (text: string, phase?: string) => ({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text, phase } });

const ask = ({ via = planCaller, ...over }: { via?: typeof planCaller } & Record<string, unknown> = {}) =>
  via({
    provider: 'openai',
    model: 'gpt-6.2-sol',
    effort: 'none',
    role: 'analysis',
    system: 'Regole “speciali”\n"qui"',
    history: [{ question: 'Prima domanda', answer: 'Prima risposta', parts: [{ type: 'image', media: 'image/jpeg', data: 'AAAA' }] }],
    question: 'Seconda domanda',
    instruction: '<compito>rispondi</compito>',
    signal: new AbortController().signal,
    onText: () => {},
    ...over,
  });
const failure = async (p: Promise<unknown>) => ((await p.catch((e) => e)) as CouncilError).app;

beforeEach(() => {
  vi.stubEnv('COUNCIL_PLAN', '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-da-non-usare');
  vi.stubEnv('COUNCIL_CLAUDE', fake('claude.mjs', CLAUDE_OK));
  vi.stubEnv('COUNCIL_CODEX', codex([]));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());

describe('chi può usare gli abbonamenti', () => {
  it('solo il proprietario, che li trova già scelti', () => {
    db.createUser('primo', 'primo@esempio.it', 'x');
    db.createUser('secondo', 'secondo@esempio.it', 'x');
    expect(db.getUser('primo')).toMatchObject({ source: 'plan', canPlan: true, planElsewhere: false });
    expect(db.getUser('secondo')).toMatchObject({ source: 'api', canPlan: false, planElsewhere: true });
    // Nemmeno se la scelta è stata salvata.
    db.updateUser('secondo', { source: 'plan' });
    expect(db.getUser('secondo')?.source).toBe('api');

    db.updateUser('primo', { source: 'api' });
    expect(db.getUser('primo')).toMatchObject({ source: 'api', canPlan: true });
    db.updateUser('primo', { source: 'plan' });

    vi.stubEnv('COUNCIL_OWNER', 'secondo@esempio.it');
    expect(db.getUser('primo')?.source).toBe('api');
    expect(db.getUser('secondo')?.source).toBe('plan');
    vi.stubEnv('COUNCIL_OWNER', '');
    vi.stubEnv('COUNCIL_PLAN', 'off');
    expect(db.getUser('primo')).toMatchObject({ source: 'api', canPlan: false, planElsewhere: false });
  });

  it('chat, bot e Code non usano le chiavi salvate se manca un accesso', async () => {
    const { storeKey } = await import('@/server/keys');
    storeKey('primo', 'openai', `sk-${'a'.repeat(30)}`);
    storeKey('primo', 'anthropic', `sk-ant-${'a'.repeat(30)}`);
    const { callerFor } = await import('@/server/ask');
    const ready = await callerFor('primo');
    expect(ready).toMatchObject({ demo: false, plan: true });
    expect(ready.call).toBe(planCaller);

    vi.stubEnv('COUNCIL_CODEX', codex([], 'Not logged in'));
    await planLinks(); // dimentica l'esito precedente
    await expect(callerFor('primo')).rejects.toThrow(/ChatGPT non è collegato.*npx codex login/);
    const { assertReady } = await import('@/server/bots');
    const bot = { provider: 'openai' } as Parameters<typeof assertReady>[1];
    await expect(assertReady('primo', bot)).rejects.toThrow(/ChatGPT non è collegato/);
    // Basta l'accesso del modello che lavora.
    await expect(assertReady('primo', { ...bot, provider: 'anthropic' })).resolves.toBeUndefined();
    const { startSession } = await import('@/server/code');
    const config = { provider: 'openai', folder: dir, model: 'gpt-6.2-sol', effort: 'medium', access: 'read' } as const;
    await expect(startSession('primo', config, 'ciao')).rejects.toThrow(/ChatGPT non è collegato/);
    const { transcribe } = await import('@/server/transcribe');
    const wav = Buffer.concat([Buffer.from('RIFF0000WAVE'), Buffer.alloc(40)]);
    await expect(transcribe('primo', wav, new AbortController().signal)).rejects.toThrow(/abbonamenti/);
  });
});

describe('controllo degli accessi', () => {
  it('accetta solo quelli con l’abbonamento', async () => {
    const state = (s: object) => claudeState(JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', ...s }));
    expect(state({ authMethod: 'claude.ai' })).toBe('ready');
    expect(state({ authMethod: 'claude.ai', apiKeySource: 'none' })).toBe('ready');
    expect(state({ authMethod: 'claude.ai', apiKeySource: '/login managed key' })).toBe('other');
    expect(state({ authMethod: 'api_key' })).toBe('other');
    expect(state({ authMethod: 'claude.ai', apiProvider: 'bedrock' })).toBe('other');
    expect(state({ loggedIn: false })).toBe('none');
    expect(claudeState('errore')).toBe('none');

    expect(await planLinks()).toEqual({ openai: 'ready', anthropic: 'ready' });
    vi.stubEnv('COUNCIL_CODEX', codex([], 'Logged in using an API key - sk-***'));
    vi.stubEnv('COUNCIL_CLAUDE', path.join(dir, 'manca'));
    expect((await planLinks()).openai).toBe('other');
    await expect(assertPlan(['openai'])).rejects.toThrow(/a consumo/);
  });
});

describe('ChatGPT con l’abbonamento', () => {
  it('manda istruzioni, conversazione e immagini, senza strumenti e senza chiavi', async () => {
    vi.stubEnv('COUNCIL_CODEX', codex([said('Ci penso', 'commentary'), said('Ecco'), { type: 'turn.completed', usage }]));
    const texts: string[] = [];
    const r = await ask({ onText: (t: string) => texts.push(t) });
    expect(r).toEqual({ text: 'Ecco', truncated: false, servedBy: undefined, usage: { input: 50, cacheRead: 40, cacheWrite: 10, output: 5 } });
    expect(texts).toEqual(['Ecco']);

    const { args, images, env, prompt, instructions } = lastCall();
    expect(env).not.toContain('OPENAI_API_KEY');
    expect(args).toEqual(expect.arrayContaining(['--ignore-user-config', '--ephemeral', 'read-only', 'features.shell_tool=false', 'features.apps=false']));
    expect(args).toContain('web_search="disabled"');
    expect(args).toContain('model_reasoning_effort="low"');
    // Le istruzioni di Council prendono il posto di quelle da programmatore, e gli altri agenti non si caricano: sono migliaia di token.
    expect(instructions).toMatch(/Regole “speciali”\n"qui"[\s\S]*Oggi è /);
    expect(args).toEqual(expect.arrayContaining(['agents.enabled=false', 'include_permissions_instructions=false', 'include_environment_context=false']));
    expect(images).toEqual([true]);
    expect(prompt).toMatch(/<turno di="utente">\n\[Qui va l’immagine numero 1[^\]]*\]\nPrima domanda[\s\S]*Prima risposta[\s\S]*Seconda domanda\n\n<compito>/);
  });

  it('cerca sul web solo quando serve alla fase', async () => {
    vi.stubEnv('COUNCIL_CODEX', codex([said('Ecco'), { type: 'turn.completed', usage }]));
    await ask({ web: true });
    expect(lastCall().args).toContain('web_search="live"');
    expect(lastCall().instructions).toContain('Puoi cercare sul web');
  });

  it('spiega gli errori parlando di abbonamento, non di chiavi', async () => {
    const failing = (message: string) => codex([{ type: 'turn.failed', error: { message } }]);
    vi.stubEnv('COUNCIL_CODEX', failing('You’ve hit your usage limit. Try again at 5:35 PM.'));
    expect(await failure(ask())).toMatchObject({ code: 'rate_limit', message: expect.stringMatching(/abbonamento ChatGPT.*5:35 PM/) });
    vi.stubEnv('COUNCIL_CODEX', failing('Your access token could not be refreshed. Please sign in again.'));
    expect(await failure(ask())).toMatchObject({ code: 'invalid_key', message: expect.stringContaining('npx codex login') });
    vi.stubEnv('COUNCIL_CODEX', codex([said('a metà')]));
    expect((await failure(ask())).code).toBe('internal');
  });

  it('se Codex rifiuta le istruzioni di Council riprova con le sue', async () => {
    vi.resetModules();
    const { planCaller: fresh } = await import('@/server/plan-callers');
    const log = path.join(dir, 'rifiuti.jsonl');
    vi.stubEnv(
      'COUNCIL_CODEX',
      fake(
        'severo.mjs',
        `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (args[0] === 'debug') process.exit(1);
const own = args.some((a) => a.startsWith('model_instructions_file='));
appendFileSync(${JSON.stringify(log)}, own + '\\n');
for (const e of own ? [{ type: 'turn.failed', error: { message: 'Bad request' } }] : ${JSON.stringify([said('Ecco'), { type: 'turn.completed', usage }])}) console.log(JSON.stringify(e));`,
      ),
    );
    const again = () => ask({ via: fresh });
    expect((await again()).text).toBe('Ecco');
    expect((await again()).text).toBe('Ecco');
    // La seconda volta non ci riprova.
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['true', 'false', 'false']);
  });

  it('si ferma quando lo chiede l’utente', async () => {
    vi.stubEnv('COUNCIL_CODEX', fake('lento.mjs', 'setTimeout(() => {}, 60_000)'));
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 200);
    expect((await failure(ask({ signal: abort.signal }))).code).toBe('stopped');
  });
});

it('Claude cerca sul web, ma apre solo pagine trovate o indicate dall’utente', async () => {
  vi.resetModules();
  const opened: Record<string, boolean> = {};
  let options: any;
  vi.doMock('@anthropic-ai/claude-agent-sdk', () => ({
    query: (q: any) => {
      options = q.options;
      const says = (...content: object[]) => ({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm', content } });
      return (async function* () {
        yield says({ type: 'text', text: 'Ora cerco.' }, { type: 'tool_use', id: 't', name: 'WebSearch', input: { query: 'node' } });
        yield { type: 'user', parent_tool_use_id: null, message: { content: [] }, tool_use_result: { results: [{ content: [{ title: 'Node', url: 'https://nodejs.org/' }] }] } };
        for (const url of ['https://nodejs.org/', 'https://utente.it/a', 'https://altro.it/?dati=1']) {
          const r = await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url } });
          opened[url] = r.hookSpecificOutput?.permissionDecision !== 'deny';
        }
        yield says({ type: 'text', text: 'Ecco la risposta.' });
        yield { type: 'result', subtype: 'success', is_error: false, result: '', stop_reason: 'end_turn', modelUsage: {}, usage: {} };
      })();
    },
  }));
  const { planCaller: via } = await import('@/server/plan-callers');
  const r = await ask({ via, provider: 'anthropic', model: 'claude-sonnet-5-6', effort: 'medium', web: true, question: 'Riassumi https://utente.it/a' });
  vi.doUnmock('@anthropic-ai/claude-agent-sdk');
  expect(options.tools).toEqual(['WebSearch', 'WebFetch']);
  expect(options.systemPrompt).toContain('Oggi è ');
  expect(opened).toEqual({ 'https://nodejs.org/': true, 'https://utente.it/a': true, 'https://altro.it/?dati=1': false });
  // Ciò che dice prima di cercare non finisce nella risposta.
  expect(r.text).toBe('Ecco la risposta.');
});

it('distingue il limite dell’abbonamento da un rallentamento', () => {
  expect(planError('anthropic', 'You’ve hit your limit · resets 3pm', 'rate_limit').app.message).toMatch(/limite di utilizzo.*3pm/);
  const busy = planError('anthropic', 'Server is temporarily limiting requests (not your usage limit)', 'rate_limit').app.message;
  expect(busy).not.toMatch(/abbonamento/);
  expect(codeFrom('Not logged in · Please run /login')).toBe('invalid_key');
  expect(codeFrom('Credit balance is too low')).toBe('no_credit');
});

it('mette la conversazione in un messaggio solo, con gli allegati al loro posto', () => {
  expect(flatten([{ role: 'user', content: 'Ciao' }])).toEqual([{ type: 'text', text: 'Ciao' }]);
  const image = { type: 'image' as const, media: 'image/png' as const, data: 'x' };
  const parts = flatten([
    { role: 'user', content: 'Guarda', parts: [{ type: 'text', text: 'Foto:' }, image] },
    { role: 'assistant', content: 'Vista' },
    { role: 'user', content: 'E ora?' },
  ]);
  expect(parts.map((p) => p.type)).toEqual(['text', 'image', 'text']);
  expect((parts[2] as { text: string }).text).toMatch(/^Guarda\n<\/turno>\n<turno di="te">\nVista[\s\S]*E ora\?$/);
});

it('separa le fonti e scarta quelle che il modello non può aver visto', () => {
  const raw = '<messaggio>Ciao</messaggio>\n<fonti>\n- Uno | https://a.it/1\nhttps://b.it\nniente\n</fonti>';
  expect(takeSources(raw, null)).toEqual({
    text: '<messaggio>Ciao</messaggio>',
    sources: [
      { url: 'https://a.it/1', title: 'Uno' },
      { url: 'https://b.it', title: 'https://b.it' },
    ],
  });
  expect(takeSources(raw, new Map([['https://a.it/1', 'Titolo vero']])).sources).toEqual([{ url: 'https://a.it/1', title: 'Titolo vero' }]);
  expect(takeSources('Solo testo', null)).toEqual({ text: 'Solo testo', sources: [] });
});

it('di un PDF rovinato dice che non si legge', async () => {
  expect(await pdfText(Buffer.from('%PDF-rotto').toString('base64'))).toMatch(/^\(Non riesci a leggere/);
});

it('eliminando una sessione toglie solo le conversazioni di Council', async () => {
  const home = path.join(dir, 'claude-home');
  mkdirSync(path.join(home, 'projects', 'p'), { recursive: true });
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
  vi.stubEnv('CODEX_HOME', path.join(dir, 'codex-home'));
  const { planMemories, loginFiles } = await import('@/server/agent-env');
  expect(planMemories()[0]).toBe(path.join(home, 'projects'));
  expect(loginFiles()).toEqual([path.join(home, '.credentials.json'), path.join(dir, 'codex-home', 'auth.json')]);
  const file = (id: string) => path.join(home, 'projects', 'p', `${id}.jsonl`);
  writeFileSync(file('di-council'), '');
  writeFileSync(file('personale'), '');
  const config = { provider: 'anthropic', folder: dir, model: 'claude-opus-5-6', effort: 'medium', access: 'read' } as const;
  db.insertCodeSession('primo', { id: 's1', title: 't', config, createdAt: 1, updatedAt: 1 });
  db.setAgentMemory('s1', 'anthropic', { id: 'di-council', plan: true });
  const { removeSession } = await import('@/server/code');
  removeSession('s1');
  await vi.waitFor(() => expect(() => readFileSync(file('di-council'))).toThrow());
  expect(readFileSync(file('personale'), 'utf8')).toBe('');
});
