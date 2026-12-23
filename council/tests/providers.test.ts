import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { CouncilError } from '@/server/errors';
import { liveCaller, verifyKey, type CallRequest } from '@/server/providers';

// Un server locale che parla come le API vere: si provano gli SDK ufficiali senza rete e senza chiavi.
let server: Server;
let handler: (path: string, body: any, res: ServerResponse) => void;
let seen: { path: string; body: any; headers: IncomingMessage['headers'] }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ path: req.url!, body, headers: req.headers });
      handler(req.url!, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OPENAI_BASE_URL = `${url}/v1`;
  process.env.ANTHROPIC_BASE_URL = url;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  seen = [];
  delete process.env.COUNCIL_STEP_TIMEOUT_MS;
});

const sse = (res: ServerResponse, events: any[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
const json = (res: ServerResponse, status: number, body: unknown) => {
  // x-should-retry: false evita le attese dei nuovi tentativi automatici degli SDK
  res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
  res.end(JSON.stringify(body));
};

const call = liveCaller({ openai: 'sk-test', anthropic: 'sk-ant-test' });
function request(provider: 'openai' | 'anthropic', patch: Partial<CallRequest> = {}) {
  const chunks: string[] = [];
  const req: CallRequest = {
    provider,
    model: provider === 'openai' ? 'gpt-6.2-sol' : 'claude-opus-5-6',
    effort: 'high',
    role: 'analysis',
    history: [{ question: 'prima', answer: 'risposta' }],
    question: 'DOMANDA',
    instruction: 'COMPITO',
    signal: new AbortController().signal,
    onText: (t) => chunks.push(t),
    ...patch,
  };
  return { result: call(req), chunks };
}

const claudeEvents = (stop_reason: string, model = 'claude-opus-5-6') => [
  {
    type: 'message_start',
    message: {
      id: 'm', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 3, output_tokens: 1 },
    },
  },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Ciao ' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'mondo' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } },
  { type: 'message_stop' },
];

it('OpenAI: invia sforzo e contesto, legge testo e token', async () => {
  handler = (_p, _b, res) =>
    sse(res, [
      { type: 'response.output_text.delta', delta: 'Ciao ' },
      { type: 'response.output_text.delta', delta: 'mondo' },
      {
        type: 'response.completed',
        response: {
          status: 'completed',
          usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 }, output_tokens: 7 },
        },
      },
    ]);
  const { result, chunks } = request('openai');
  expect(await result).toMatchObject({
    text: 'Ciao mondo',
    usage: { input: 50, cacheRead: 40, cacheWrite: 10, output: 7 },
  });
  expect(chunks).toEqual(['Ciao ', 'mondo']);
  expect(seen[0].path).toBe('/v1/responses');
  expect(seen[0].body).toMatchObject({ reasoning: { effort: 'high' }, store: false });
  expect(seen[0].body.instructions).toBeUndefined();
  expect(seen[0].body.input.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
});

it('Anthropic: invia sforzo e contesto, legge testo e token', async () => {
  handler = (_p, _b, res) => sse(res, claudeEvents('end_turn'));
  const { result, chunks } = request('anthropic');
  const r = await result;
  expect(r).toMatchObject({ text: 'Ciao mondo', usage: { input: 10, cacheRead: 5, cacheWrite: 3, output: 20 } });
  expect(r.servedBy).toBeUndefined();
  expect(chunks.join('')).toBe('Ciao mondo');
  expect(seen[0].body).toMatchObject({
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
    fallbacks: 'default',
  });
  expect(seen[0].headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
});

it('Anthropic: Haiku non supporta il modello di riserva, quindi non lo chiede', async () => {
  handler = (_p, _b, res) => sse(res, claudeEvents('end_turn', 'claude-haiku-5-5'));
  await request('anthropic', { model: 'claude-haiku-5-5' }).result;
  expect(seen[0].body.fallbacks).toBeUndefined();
});

it('segnala risposte troncate, rifiuti e modello di riserva', async () => {
  handler = (_p, _b, res) => sse(res, claudeEvents('max_tokens', 'claude-opus-4-8'));
  expect(await request('anthropic').result).toMatchObject({ truncated: true, servedBy: 'claude-opus-4-8' });
  handler = (_p, _b, res) => sse(res, claudeEvents('refusal'));
  await expect(request('anthropic').result).rejects.toMatchObject({ app: { code: 'refusal' } });
});

const oa = (code: string | null, type = 'x') => ({ error: { message: 'm', code, type } });
const an = (type: string, message = 'm') => ({ type: 'error', error: { type, message } });
it.each([
  ['openai', 401, oa('invalid_api_key'), 'invalid_key'],
  ['openai', 429, oa('insufficient_quota'), 'no_credit'],
  ['openai', 429, oa('rate_limit_exceeded'), 'rate_limit'],
  ['openai', 404, oa('model_not_found'), 'model_unavailable'],
  ['openai', 400, oa('context_length_exceeded'), 'too_long'],
  ['openai', 400, oa('altro'), 'bad_request'],
  ['openai', 503, oa(null), 'overloaded'],
  ['anthropic', 401, an('authentication_error'), 'invalid_key'],
  ['anthropic', 400, an('invalid_request_error', 'Your credit balance is too low'), 'no_credit'],
  ['anthropic', 402, an('billing_error'), 'no_credit'],
  ['anthropic', 429, an('rate_limit_error'), 'rate_limit'],
  ['anthropic', 404, an('not_found_error'), 'model_unavailable'],
  ['anthropic', 529, an('overloaded_error'), 'overloaded'],
] as const)('%s %i diventa un messaggio chiaro', async (provider, status, payload, code) => {
  handler = (_p, _b, res) => json(res, status, payload);
  await expect(request(provider).result).rejects.toMatchObject({ app: { code, provider } });
});

it('gestisce errori e connessioni cadute a metà risposta', async () => {
  handler = (_p, _b, res) => sse(res, [...claudeEvents('end_turn').slice(0, 3), an('overloaded_error')]);
  await expect(request('anthropic').result).rejects.toMatchObject({ app: { code: 'overloaded' } });
  handler = (_p, _b, res) => sse(res, [{ type: 'response.output_text.delta', delta: 'a' }]);
  await expect(request('openai').result).rejects.toMatchObject({ app: { code: 'network' } });
  handler = (_p, _b, res) =>
    sse(res, [{ type: 'response.failed', response: { error: { code: 'rate_limit_exceeded', message: 'm' } } }]);
  await expect(request('openai').result).rejects.toMatchObject({ app: { code: 'rate_limit' } });
});

it.each(['openai', 'anthropic'] as const)('%s: rispetta il tempo massimo e l’interruzione', async (provider) => {
  handler = () => {}; // non risponde mai
  process.env.COUNCIL_STEP_TIMEOUT_MS = '150';
  await expect(request(provider).result).rejects.toMatchObject({ app: { code: 'timeout' } });
  delete process.env.COUNCIL_STEP_TIMEOUT_MS;
  const abort = new AbortController();
  const { result } = request(provider, { signal: abort.signal });
  setTimeout(() => abort.abort(), 50);
  await expect(result).rejects.toMatchObject({ app: { code: 'stopped' } });
});

it('verifica le chiavi', async () => {
  handler = (_p, _b, res) => json(res, 200, { object: 'list', data: [], has_more: false });
  await verifyKey('openai', 'sk-x');
  await verifyKey('anthropic', 'sk-ant-x');
  handler = (_p, _b, res) => json(res, 401, an('authentication_error'));
  await expect(verifyKey('anthropic', 'sk-ant-x')).rejects.toBeInstanceOf(CouncilError);
  handler = (_p, _b, res) => json(res, 403, oa(null));
  await verifyKey('openai', 'sk-x'); // permessi limitati: accettata
});

it('ai livelli più alti lascia più spazio alla risposta', async () => {
  handler = (_p, _b, res) => sse(res, claudeEvents('end_turn'));
  await request('anthropic', { effort: 'max' }).result;
  expect(seen[0].body).toMatchObject({ output_config: { effort: 'max' }, max_tokens: 128_000 });
  handler = (_p, _b, res) =>
    sse(res, [
      { type: 'response.output_text.delta', delta: 'Ciao' },
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } } },
    ]);
  await request('openai', { effort: 'xhigh' }).result;
  expect(seen[1].body.reasoning).toEqual({ effort: 'xhigh' });
  expect(seen[1].body.max_output_tokens).toBeUndefined();
  await request('openai', { effort: 'none', model: 'gpt-6-luna' }).result;
  expect(seen[2].body).toMatchObject({ reasoning: { effort: 'none' }, max_output_tokens: 64_000 });
});

it('OpenAI distingue gli aggiornamenti di lavoro dal testo finale anche senza delta conclusivi', async () => {
  handler = (_p, _b, res) => sse(res, [
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message', phase: 'commentary' } },
    { type: 'response.output_text.delta', output_index: 0, delta: 'Sto verificando' },
    { type: 'response.completed', response: { status: 'completed', output: [
      { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: 'Sto verificando' }] },
      { type: 'message', phase: 'final_answer', content: [{ type: 'output_text', text: '42' }] },
    ] } },
  ]);
  const { result, chunks } = request('openai');
  expect((await result).text).toBe('42');
  expect(chunks).toEqual([]);
});
