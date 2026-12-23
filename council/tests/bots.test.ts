import { mkdtempSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  fromWall,
  monthOf,
  nextCheck,
  parseBotConfig,
  parseReply,
  reminderTime,
  type Bot,
  type BotConfig,
} from '@/lib/bots';

const ROME = 'Europe/Rome';
const at = (iso: string) => Date.parse(iso);

const CONFIG: BotConfig = {
  name: 'Vedetta',
  shape: 'disco',
  instructions: 'Avvisami se esce una nuova versione di Node.',
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  effort: 'low',
  web: true,
  schedule: { kind: 'hours', every: 6 },
  monthlyLimit: 5,
};

describe('orari', () => {
  it('trova il prossimo controllo nel fuso dell’utente', () => {
    const daily = { kind: 'daily', time: '08:30' } as const;
    expect(nextCheck(daily, ROME, at('2026-12-22T06:00:00Z'))).toBe(at('2026-12-22T07:30:00Z'));
    expect(nextCheck(daily, ROME, at('2026-12-22T07:30:00Z'))).toBe(at('2026-12-23T07:30:00Z'));
    expect(nextCheck({ kind: 'hours', every: 3 }, ROME, 1000)).toBe(1000 + 3 * 3_600_000);
    expect(nextCheck({ kind: 'manual' }, ROME, 0)).toBeNull();
  });

  it('salta il fine settimana e rispetta il giorno scelto', () => {
    // Il 25 dicembre 2026 è venerdì.
    const friday = at('2026-12-25T12:00:00Z');
    expect(nextCheck({ kind: 'weekdays', time: '09:00' }, ROME, friday)).toBe(at('2026-12-28T08:00:00Z'));
    expect(nextCheck({ kind: 'weekly', day: 5, time: '09:00' }, ROME, friday)).toBe(at('2027-01-01T08:00:00Z'));
  });

  it('tiene conto dell’ora legale', () => {
    const daily = { kind: 'daily', time: '08:00' } as const;
    // In Italia l'ora legale 2027 inizia il 28 marzo.
    expect(nextCheck(daily, ROME, at('2027-03-27T12:00:00Z'))).toBe(at('2027-03-28T06:00:00Z'));
    expect(nextCheck(daily, ROME, at('2027-03-26T12:00:00Z'))).toBe(at('2027-03-27T07:00:00Z'));
    // Le 02:30 di quella notte non esistono: deve comunque dare un orario vicino, senza bloccarsi.
    const t = fromWall({ year: 2027, month: 3, day: 28, hour: 2, minute: 30 }, ROME);
    expect(Math.abs(t - at('2027-03-28T01:00:00Z'))).toBeLessThanOrEqual(3_600_000);
  });

  it('usa il mese del fuso dell’utente', () => {
    expect(monthOf(at('2026-12-31T23:30:00Z'), ROME)).toBe('2027-01');
  });

  it('accetta solo promemoria validi e futuri', () => {
    const now = at('2026-12-22T10:00:00Z');
    expect(reminderTime('2026-12-23T09:00', ROME, now)).toBe(at('2026-12-23T08:00:00Z'));
    for (const bad of ['domani', '2026-02-31T09:00', '2026-12-23T25:00', '2020-01-01T09:00', '2099-01-01T09:00']) {
      expect(reminderTime(bad, ROME, now)).toBeNull();
    }
  });
});

describe('lettura delle risposte', () => {
  it('separa messaggio, appunti e promemoria e ignora il resto', () => {
    const r = parseReply(
      'Ora cerco.<messaggio>\nEcco **tutto**.\n</messaggio>\n<memoria>- nota</memoria><promemoria quando="2026-12-23T09:00">Chiama</promemoria>',
    );
    expect(r).toEqual({
      message: 'Ecco **tutto**.',
      quiet: null,
      memory: '- nota',
      reminders: [{ when: '2026-12-23T09:00', text: 'Chiama' }],
    });
  });
  it('riconosce il silenzio', () => {
    expect(parseReply('<nessuna_novita>Tutto uguale</nessuna_novita>')).toMatchObject({ message: '', quiet: 'Tutto uguale' });
  });
  it('senza marcature mostra il testo; un messaggio troncato resta leggibile', () => {
    expect(parseReply('Testo libero <memoria>x</memoria>')).toMatchObject({ message: 'Testo libero', memory: 'x' });
    expect(parseReply('<messaggio>A metà')).toMatchObject({ message: 'A metà' });
  });
  it('appunti troncati non cancellano quelli vecchi', () => {
    expect(parseReply('<messaggio>ok</messaggio><memoria>a met').memory).toBeNull();
  });
});

describe('configurazione', () => {
  it('accetta quella valida e spiega cosa non va', () => {
    expect(parseBotConfig(CONFIG)).toEqual(CONFIG);
    const bad: [Partial<Record<keyof BotConfig, unknown>>, RegExp][] = [
      [{ name: '  ' }, /nome/],
      [{ instructions: '' }, /cosa deve fare/],
      [{ model: 'gpt-6-luna' }, /modello/],
      [{ schedule: { kind: 'hours', every: 0 } }, /orario/],
      [{ schedule: { kind: 'daily', time: '25:00' } }, /orario/],
      [{ monthlyLimit: 0 }, /limite/],
      [{ monthlyLimit: NaN }, /limite/],
    ];
    for (const [patch, message] of bad) expect(parseBotConfig({ ...CONFIG, ...patch })).toMatch(message);
  });
});

// ---------- Il motore, con un server locale al posto dei provider ----------

let server: Server;
let seen: { path: string; body: any }[] = [];
let answer: (res: ServerResponse, body: any, path: string) => void;
const user = 'u1';

let db: typeof import('@/server/db');
let bots: typeof import('@/server/bots');
let keys: typeof import('@/server/keys');

beforeAll(async () => {
  process.env.COUNCIL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'council-bots-'));
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ path: req.url!, body });
      answer(res, body, req.url!);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_BASE_URL = url;
  process.env.OPENAI_BASE_URL = `${url}/v1`;
  db = await import('@/server/db');
  bots = await import('@/server/bots');
  keys = await import('@/server/keys');
  db.createUser(user, 'a@b.it', 'x');
  keys.storeKey(user, 'anthropic', 'sk-ant-prova-prova-prova');
  keys.storeKey(user, 'openai', 'sk-prova-prova-prova-prova');
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  seen = [];
  db.updateUser(user, { demo: false });
  for (const b of db.listBots(user)) bots.removeBot(b.id);
});

const sse = (res: ServerResponse, events: any[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
const claude = (text: string, extra: { stop?: string; blocks?: any[]; searches?: number } = {}) => {
  const blocks = [...(extra.blocks ?? []), { type: 'text', text: '', citations: null }];
  return [
    {
      type: 'message_start',
      message: {
        id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null,
        usage: { input_tokens: 1000, output_tokens: 1 },
      },
    },
    ...blocks.flatMap((b, index) => [
      { type: 'content_block_start', index, content_block: b },
      ...(b.type === 'text' ? [{ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }] : []),
      { type: 'content_block_stop', index },
    ]),
    {
      type: 'message_delta',
      delta: { stop_reason: extra.stop ?? 'end_turn' },
      usage: { output_tokens: 100, server_tool_use: { web_search_requests: extra.searches ?? 0 } },
    },
    { type: 'message_stop' },
  ];
};
const says = (text: string, extra?: Parameters<typeof claude>[1]) => {
  answer = (res) => sse(res, claude(text, extra));
};
const failing = (status: number, type: string) => {
  answer = (res) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
    res.end(JSON.stringify({ type: 'error', error: { type, message: type } }));
  };
};

const get = (id: string) => db.getBot(user, id)!;
async function idle(id: string) {
  while (bots.summaryOf(get(id)).doing) await new Promise((r) => setTimeout(r, 5));
}
async function make(patch: Partial<BotConfig> = {}): Promise<Bot> {
  says('<messaggio>Ciao!</messaggio>');
  const bot = await bots.createBot(user, { ...CONFIG, ...patch }, ROME);
  await idle(bot.id);
  seen = [];
  return get(bot.id);
}
/** Porta avanti l'orologio dello scheduler fino al prossimo controllo. */
async function wake(id: string) {
  bots.tick(get(id).nextCheckAt! + 1);
  await idle(id);
}

it('appena creato si presenta, senza cercare sul web', async () => {
  says('<messaggio>Ciao, ci penso io.</messaggio>');
  const { id } = await bots.createBot(user, CONFIG, ROME);
  expect(bots.summaryOf(get(id)).doing).toBe('Si prepara');
  await idle(id);
  expect(seen[0].body.tools).toBeUndefined();
  expect(bots.entriesOf(id)).toMatchObject([{ kind: 'intro', status: 'done', text: 'Ciao, ci penso io.' }]);
  expect(bots.summaryOf(get(id))).toMatchObject({ unread: 1, last: { text: 'Ciao, ci penso io.' } });
});

it('al controllo scrive per primo, con ricerche, fonti, appunti e costo', async () => {
  const bot = await make();
  says('<messaggio>È uscita la 26.</messaggio><memoria>- vista la 26</memoria>', {
    searches: 2,
    blocks: [
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'nuova versione node' } },
      { type: 'text', text: '', citations: [{ type: 'web_search_result_location', url: 'https://nodejs.org', title: 'Node', cited_text: '', encrypted_index: '' }] },
    ],
  });
  bots.tick(bot.nextCheckAt! - 1);
  expect(bots.summaryOf(get(bot.id)).doing).toBeNull(); // non è ancora ora
  await wake(bot.id);
  expect(seen).toHaveLength(1);
  expect(seen[0].body.tools).toMatchObject([{ type: 'web_search_20260318', max_uses: 8, user_location: { timezone: ROME } }]);
  const last = bots.entriesOf(bot.id).at(-1)!;
  expect(last).toMatchObject({
    kind: 'check',
    searches: ['nuova versione node'],
    sources: [{ url: 'https://nodejs.org', title: 'Node' }],
  });
  // 1.000 token in ingresso, 100 in uscita e due ricerche
  expect(last.cost).toBeCloseTo(0.0001 + 0.00005 + 0.02, 6);
  const after = get(bot.id);
  expect(after.memory).toBe('- vista la 26');
  expect(after.spent).toBeGreaterThan(last.cost!);
  expect(after.nextCheckAt!).toBe(bot.nextCheckAt! + 6 * 3_600_000);
});

it('se non c’è nulla resta in silenzio: niente pallino, e il silenzio non entra nella conversazione', async () => {
  const bot = await make();
  db.markRead(bot.id);
  says('<nessuna_novita>Nessuna versione nuova.</nessuna_novita>');
  await wake(bot.id);
  expect(bots.entriesOf(bot.id).at(-1)).toMatchObject({ quiet: true, text: 'Nessuna versione nuova.' });
  expect(bots.summaryOf(get(bot.id))).toMatchObject({ unread: 0, last: { text: 'Ciao!' } });
  await wake(bot.id);
  const sent = JSON.stringify(seen.at(-1)!.body.messages);
  expect(sent).toContain('Ciao!');
  expect(sent).not.toContain('Nessuna versione nuova');
  expect(seen.at(-1)!.body.messages[0].role).toBe('user');
});

it('risponde ai messaggi, anche a quelli arrivati mentre lavora', async () => {
  const bot = await make();
  const waiting: ServerResponse[] = [];
  answer = (res) => waiting.push(res);
  bots.say(user, bot, 'primo');
  await expect.poll(() => waiting.length).toBe(1);
  bots.say(user, get(bot.id), 'secondo');
  bots.say(user, get(bot.id), 'terzo');
  await expect(bots.checkNow(user, get(bot.id))).rejects.toThrow(/già lavorando/);
  sse(waiting[0], claude('<messaggio>al primo</messaggio>'));
  await expect.poll(() => waiting.length).toBe(2);
  sse(waiting[1], claude('<messaggio>agli altri</messaggio>'));
  await idle(bot.id);
  const task = JSON.stringify(seen[1].body.messages.at(-1));
  expect(task).toContain('secondo');
  expect(task).toContain('terzo');
  expect(task).not.toContain('primo');
  expect(JSON.stringify(seen[1].body.messages)).toContain('al primo');
  expect(bots.entriesOf(bot.id).map((e) => e.text)).toEqual(['Ciao!', 'primo', 'al primo', 'secondo', 'terzo', 'agli altri']);
});

it('imposta un promemoria e all’ora giusta scrive', async () => {
  const bot = await make({ schedule: { kind: 'manual' } });
  says('<messaggio>Va bene.</messaggio><promemoria quando="2027-06-01T09:00">Chiama Anna</promemoria><promemoria quando="ieri">x</promemoria>');
  bots.say(user, bot, 'ricordami…');
  await idle(bot.id);
  const time = at('2027-06-01T07:00:00Z');
  expect(get(bot.id).reminders).toMatchObject([{ at: time, text: 'Chiama Anna' }]);
  expect(bots.entriesOf(bot.id).at(-1)).toMatchObject({ reminders: [{ text: 'Chiama Anna' }], notice: expect.stringMatching(/promemoria/) });
  bots.tick(time - 1);
  expect(bots.summaryOf(get(bot.id)).doing).toBeNull();
  // Anche se il modello non risponde, il promemoria arriva.
  failing(500, 'api_error');
  bots.tick(time);
  await idle(bot.id);
  expect(bots.entriesOf(bot.id).at(-1)).toMatchObject({ kind: 'reminder', status: 'done', text: '**Promemoria:** Chiama Anna' });
  expect(get(bot.id).reminders).toEqual([]);
});

it('con una chiave non valida si mette in pausa e lo dice, poi riparte', async () => {
  const bot = await make();
  db.markRead(bot.id);
  failing(401, 'authentication_error');
  await wake(bot.id);
  expect(bots.summaryOf(get(bot.id))).toMatchObject({ active: false, nextCheckAt: null, unread: 1, problem: expect.stringMatching(/chiave/) });
  bots.tick(Date.now() + 1e12);
  expect(bots.summaryOf(get(bot.id)).doing).toBeNull();
  says('<messaggio>Rieccomi.</messaggio>');
  await bots.retryLast(user, get(bot.id));
  await idle(bot.id);
  expect(get(bot.id)).toMatchObject({ active: true });
  expect(get(bot.id).problem).toBeUndefined();
  expect(get(bot.id).nextCheckAt).toBeGreaterThan(Date.now());
});

it('dopo un guasto passeggero riprova al massimo due volte, senza disturbare', async () => {
  const bot = await make({ schedule: { kind: 'weekly', day: 1, time: '09:00' } });
  db.markRead(bot.id);
  failing(529, 'overloaded_error');
  const soon = () => get(bot.id).nextCheckAt! - Date.now() < 11 * 60_000;
  await wake(bot.id);
  expect(soon()).toBe(true);
  await wake(bot.id);
  expect(soon()).toBe(true);
  await wake(bot.id);
  expect(seen).toHaveLength(3);
  expect(get(bot.id)).toMatchObject({ active: true, retries: 0 });
  expect(bots.summaryOf(get(bot.id)).unread).toBe(0);
});

it('raggiunto il limite di spesa si ferma e riparte il mese dopo', async () => {
  const bot = await make({ monthlyLimit: 0.1 });
  says('<messaggio>Caro.</messaggio>', { searches: 10 });
  await wake(bot.id);
  expect(bots.entriesOf(bot.id).at(-1)!.notice).toMatch(/limite di spesa/);
  seen = [];
  await wake(bot.id);
  expect(seen).toHaveLength(0);
  await expect(bots.assertReady(user, get(bot.id))).rejects.toThrow(/limite/);
  db.patchBot(bot.id, { spentMonth: '2020-01' });
  await wake(bot.id);
  expect(seen).toHaveLength(1);
});

it('Claude in pausa durante le ricerche: riprende da dove era', async () => {
  const bot = await make();
  let n = 0;
  answer = (res) =>
    sse(res, n++ ? claude('<messaggio>Finito.</messaggio>', { searches: 1 }) : claude('Cerco.', { stop: 'pause_turn', searches: 1 }));
  await wake(bot.id);
  expect(seen).toHaveLength(2);
  expect(seen[1].body.messages.at(-1)).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'Cerco.' }] });
  const last = bots.entriesOf(bot.id).at(-1)!;
  expect(last.text).toBe('Finito.');
  expect(last.usage!.input).toBe(2000);
});

it('OpenAI: ricerca, fonti e conteggio', async () => {
  const bot = await make({ provider: 'anthropic' });
  bots.configure(bot.id, { ...CONFIG, provider: 'openai', model: 'gpt-6-luna' }, ROME);
  answer = (res) =>
    sse(res, [
      { type: 'response.output_item.done', item: { type: 'web_search_call', id: 'w', status: 'completed', action: { type: 'search', queries: ['node 26'] } } },
      { type: 'response.output_text.delta', delta: '<messaggio>Trovata.</messaggio>' },
      {
        type: 'response.output_item.done',
        item: { type: 'message', content: [{ type: 'output_text', text: '', annotations: [
          { type: 'url_citation', url: 'https://nodejs.org', title: 'Node' },
          { type: 'url_citation', url: 'javascript:alert(1)', title: 'no' },
        ] }] },
      },
      { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 5 }, tool_usage: { web_search: { num_requests: 1 } } } },
    ]);
  await wake(bot.id);
  expect(seen[0].path).toBe('/v1/responses');
  expect(seen[0].body).toMatchObject({ store: false, max_tool_calls: 16, tools: [{ type: 'web_search' }] });
  expect(bots.entriesOf(bot.id).at(-1)).toMatchObject({
    text: 'Trovata.',
    searches: ['node 26'],
    sources: [{ url: 'https://nodejs.org', title: 'Node' }],
  });
});

it('gli appunti corretti dall’utente mentre il bot lavora non vengono sovrascritti', async () => {
  const bot = await make();
  let release!: () => void;
  answer = (res) => (release = () => sse(res, claude('<messaggio>ok</messaggio><memoria>del bot</memoria>')));
  await bots.checkNow(user, bot);
  await expect.poll(() => typeof release).toBe('function');
  db.patchBot(bot.id, { memory: 'dell’utente' });
  release();
  await idle(bot.id);
  expect(get(bot.id).memory).toBe('dell’utente');
});

it('interruzione, eliminazione durante il lavoro e riavvio del server', async () => {
  const bot = await make();
  answer = () => {};
  await bots.checkNow(user, bot);
  bots.stopWork(bot.id);
  await idle(bot.id);
  expect(bots.entriesOf(bot.id).at(-1)).toMatchObject({ status: 'stopped' });
  await bots.checkNow(user, get(bot.id));
  bots.removeBot(bot.id);
  expect(db.getBot(user, bot.id)).toBeNull();

  const other = await make();
  db.saveEntry(other.id, { id: 'morto', kind: 'check', status: 'running', text: '', sources: [], searches: [], createdAt: 1 });
  expect(bots.entriesOf(other.id).at(-1)).toMatchObject({ status: 'stopped', error: { message: expect.stringMatching(/riavviato/) } });
});

it('nessuno vede i bot degli altri', async () => {
  const bot = await make();
  db.createUser('u2', 'c@d.it', 'x');
  expect(db.getBot('u2', bot.id)).toBeNull();
  expect(bots.summaries('u2')).toEqual([]);
});

it('demo: funziona senza chiavi e senza costi, e non si mescola con i modelli veri', async () => {
  db.updateUser(user, { demo: true });
  const { id } = await bots.createBot(user, CONFIG, ROME);
  await idle(id);
  bots.say(user, get(id), 'ricordami tra 1 minuto di bere');
  await idle(id);
  expect(get(id).reminders).toMatchObject([{ text: 'bere' }]);
  expect(get(id).spent).toBe(0);
  expect(seen).toHaveLength(0);
  db.updateUser(user, { demo: false });
  says('<messaggio>vero</messaggio>');
  await wake(id);
  await idle(id);
  expect(JSON.stringify(seen[0].body.messages)).not.toContain('modalità demo:');
}, 10_000);

// ---------- ChatGPT e Claude insieme ----------

const PAIR: Partial<BotConfig> = { partner: { model: 'gpt-6-luna', effort: 'none' } };
type Stage = 'split' | 'agree' | 'part' | 'final';
const divide = () =>
  `<divisione>${JSON.stringify({ parti: [{ chi: 'Claude', cosa: 'il sito ufficiale' }, { chi: 'ChatGPT', cosa: 'le altre notizie' }] })}</divisione>`;
const chatgpt = (text: string, url?: string) => [
  { type: 'response.output_text.delta', delta: text },
  { type: 'response.output_item.done', item: { type: 'message', content: [{ type: 'output_text', text: '', annotations: url ? [{ type: 'url_citation', url, title: url }] : [] }] } },
  { type: 'response.completed', response: { usage: { input_tokens: 1000, output_tokens: 100 } } },
];
/** Ogni richiesta diventa "claude:split", "chatgpt:part"…; `reply` decide la risposta, un numero è un errore HTTP. */
function pair(reply: (who: string, stage: Stage) => string | number) {
  const flow: string[] = [];
  answer = (res, body, path) => {
    const who = path.includes('responses') ? 'chatgpt' : 'claude';
    const last = JSON.stringify((body.input ?? body.messages).at(-1));
    const stage: Stage = /VERDETTO/.test(last) ? 'agree' : /risposta sola per la persona/.test(last) ? 'final' : /vi siete divisi/.test(last) ? 'part' : 'split';
    flow.push(`${who}:${stage}`);
    const r = reply(who, stage);
    if (typeof r === 'number') {
      res.writeHead(r, { 'content-type': 'application/json', 'x-should-retry': 'false' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'x', message: 'x' } }));
    } else sse(res, who === 'claude' ? claude(r) : chatgpt(r, 'https://nodejs.org/' + stage));
  };
  return flow;
}
const text = (s: string) => `<messaggio>${s}</messaggio>`;
const lastOf = (id: string) => bots.entriesOf(id).at(-1)!;

it('insieme: si dividono il lavoro, ognuno fa la sua parte e uno le unisce', async () => {
  const bot = await make({ ...PAIR, model: 'claude-sonnet-5-6' });
  const flow = pair((who, stage) => (stage === 'split' ? divide() : stage === 'part' ? `trovato da ${who}, https://nodejs.org/part` : `${text('Ecco https://nodejs.org/part')}<memoria>nota</memoria>`));
  await wake(bot.id);
  expect([flow[0], ...flow.slice(1, 3).sort(), ...flow.slice(3)]).toEqual(['chatgpt:split', 'chatgpt:part', 'claude:part', 'claude:final']);
  const e = lastOf(bot.id);
  expect(e).toMatchObject({ text: 'Ecco https://nodejs.org/part', status: 'done' });
  expect(e.steps!.map((s) => [s.kind, s.provider, s.model])).toEqual([
    ['split', 'openai', 'gpt-6-luna'],
    ['part', 'anthropic', 'claude-sonnet-5-6'],
    ['part', 'openai', 'gpt-6-luna'],
    ['final', 'anthropic', 'claude-sonnet-5-6'],
  ]);
  expect(e.steps![0].text).toMatch(/Io: le altre notizie[\s\S]*Tu: il sito ufficiale/);
  expect(e.sources.map((s) => s.url)).toEqual(['https://nodejs.org/part']);
  expect(get(bot.id).memory).toBe('nota');
  expect(e.usage!.input).toBe(4000);
  // Ognuno cerca solo per la sua parte; chi divide e chi unisce non cercano.
  expect(seen[0].body.tools).toBeUndefined();
  expect(seen.at(-1)!.body.tools).toBeUndefined();
  expect(seen.slice(1, 3).map((s) => s.body.tools[0].max_uses ?? s.body.max_tool_calls).sort()).toEqual([10, 5]);
  expect(JSON.stringify(seen.at(-1)!.body.messages.at(-1))).toMatch(/<tua_parte>[\s\S]*trovato da claude[\s\S]*<altra_parte>[\s\S]*trovato da chatgpt/);

  // Se l'utente scrive si accordano in due. I modelli sono sempre quelli scelti.
  seen = [];
  bots.say(user, get(bot.id), 'Quando esce?');
  await idle(bot.id);
  const reply = flow.slice(4);
  expect([...reply.slice(0, 2), ...reply.slice(2, 4).sort(), ...reply.slice(4)]).toEqual(['chatgpt:split', 'claude:agree', 'chatgpt:part', 'claude:part', 'claude:final']);
  expect(lastOf(bot.id).steps!.map((s) => s.model)).toEqual(['gpt-6-luna', 'claude-sonnet-5-6', 'claude-sonnet-5-6', 'gpt-6-luna', 'claude-sonnet-5-6']);
  expect(seen.at(-1)!.body.tools).toBeUndefined();
});

it('insieme: prima si accordano, e se l’altro cambia il piano vale la sua versione', async () => {
  const bot = await make(PAIR);
  const other = divide().replace('il sito ufficiale', 'solo le date');
  const flow = pair((_, stage) => (stage === 'split' ? `Partiamo dalle date.${divide()}` : stage === 'agree' ? `Meglio così.${other}` : text(stage)));
  bots.say(user, bot, 'Quando esce?');
  await idle(bot.id);
  expect(flow.slice(0, 2)).toEqual(['chatgpt:split', 'claude:agree']);
  expect(flow).toHaveLength(5);
  expect(seen[1].body.tools).toBeUndefined();
  const mine = seen.slice(2, 4).find((s) => s.body.messages)!;
  expect(JSON.stringify(mine.body.messages.at(-1))).toMatch(/Partiamo dalle date\.[\s\S]*Meglio così\.[\s\S]*- solo le date/);
  const { steps } = lastOf(bot.id);
  expect(steps![0].text).toMatch(/^Partiamo dalle date\./);
  expect(steps![1]).toMatchObject({ kind: 'agree', agrees: false, text: 'Meglio così.\n\n- Io: solo le date\n- Tu: le altre notizie' });
});

it('insieme: ci si ferma prima se nessuno dei due trova novità o se il messaggio è un saluto', async () => {
  const bot = await make(PAIR);
  let flow = pair((who, stage) => (stage === 'split' ? divide() : `<nulla>Niente da ${who}.</nulla>`));
  await wake(bot.id);
  expect(flow).toHaveLength(3);
  expect(lastOf(bot.id)).toMatchObject({ quiet: true, text: 'Niente da claude. Niente da chatgpt.' });
  // Basta che uno dei due abbia qualcosa da dire.
  flow = pair((who, stage) => (stage === 'split' ? divide() : stage === 'final' ? text('Novità') : who === 'claude' ? '<nulla>Niente.</nulla>' : 'È uscita la 9'));
  await wake(bot.id);
  expect(flow.at(-1)).toBe('claude:final');
  expect(lastOf(bot.id).text).toBe('Novità');
  flow = pair(() => `${text('Prego!')}<semplice/>`);
  bots.say(user, get(bot.id), 'grazie');
  await idle(bot.id);
  expect(flow).toEqual(['chatgpt:split']);
  expect(lastOf(bot.id)).toMatchObject({ text: 'Prego!', model: 'gpt-6-luna' });
});

it('insieme: se uno dei due ha un problema la sua parte la fa l’altro, e lo dice', async () => {
  const bot = await make(PAIR);
  const flow = pair((who) => (who === 'claude' ? 529 : text('Da solo')));
  await wake(bot.id);
  expect(flow.map((f) => f.split(':')[0])).toEqual(['chatgpt', 'claude', 'chatgpt']);
  expect(lastOf(bot.id)).toMatchObject({ status: 'done', text: 'Da solo', notice: expect.stringMatching(/La risposta l’ha scritta ChatGPT/) });

  pair((who) => (who === 'chatgpt' ? 401 : text('x')));
  await wake(bot.id);
  expect(lastOf(bot.id)).toMatchObject({ text: 'x', notice: expect.stringMatching(/OpenAI non riconosce la chiave.*Se ne occupa Claude/) });

  // Lo stesso quando risponde a un messaggio.
  for (const lost of ['chatgpt', 'claude']) {
    pair((who, stage) => (who === lost && stage !== 'split' ? 529 : stage === 'split' ? divide() : text('y')));
    bots.say(user, get(bot.id), 'Quando esce?');
    await idle(bot.id);
    expect(lastOf(bot.id)).toMatchObject({ status: 'done', text: 'y', notice: expect.stringMatching(lost === 'claude' ? /La parte di Claude l’ha fatta ChatGPT/ : /La parte di ChatGPT l’ha fatta Claude/) });
  }

  pair((who) => (who === 'claude' ? 401 : text('x')));
  await wake(bot.id);
  expect(get(bot.id)).toMatchObject({ active: false, problem: expect.stringMatching(/Anthropic non riconosce la chiave/) });
});

it('insieme: una cosa sola la fa uno solo, senza altri passaggi', async () => {
  const bot = await make(PAIR);
  let n = 0;
  const who: string[] = [];
  answer = (res, body, path) => {
    const gpt = path.includes('responses');
    who.push(gpt ? 'chatgpt' : 'claude');
    const r = n++ ? text('Fatto') : '<divisione>{"parti": [{"chi": "Claude", "cosa": "tutto"}]}</divisione>';
    sse(res, gpt ? chatgpt(r, 'https://nodejs.org/x') : claude(r));
  };
  await wake(bot.id);
  expect(who).toEqual(['chatgpt', 'claude']);
  expect(JSON.stringify(seen.at(-1)!.body.messages.at(-1))).not.toContain('divis');
  expect(lastOf(bot.id)).toMatchObject({ text: 'Fatto', model: 'claude-haiku-5-5' });
});

it('insieme: interruzione, passaggio a un modello solo e configurazioni sbagliate', async () => {
  const bot = await make(PAIR);
  answer = () => {};
  await bots.checkNow(user, bot);
  await expect.poll(() => seen.length).toBe(1);
  bots.stopWork(bot.id);
  await idle(bot.id);
  expect(lastOf(bot.id)).toMatchObject({ status: 'stopped' });

  bots.configure(bot.id, parseBotConfig(CONFIG) as BotConfig, ROME);
  expect(get(bot.id).partner).toBeUndefined();
  const flow = pair(() => text('solo'));
  await wake(bot.id);
  expect(flow).toHaveLength(1);

  expect(parseBotConfig({ ...CONFIG, ...PAIR })).toMatchObject(PAIR);
  for (const partner of [null, { model: 'claude-opus-5-6', effort: 'low' }, { model: 'gpt-6-luna', effort: 'ultra' }]) {
    expect(parseBotConfig({ ...CONFIG, partner })).toMatch(/ChatGPT/);
  }
});

it('insieme in demo: mostra tutti i passaggi', async () => {
  db.updateUser(user, { demo: true });
  const bot = await bots.createBot(user, { ...CONFIG, ...PAIR }, ROME);
  await idle(bot.id);
  bots.say(user, get(bot.id), 'Come funziona?');
  await idle(bot.id);
  expect(lastOf(bot.id).steps!.map((s) => s.kind)).toEqual(['split', 'agree', 'part', 'part', 'final']);
  expect(seen).toHaveLength(0);
}, 15_000);

it('aspetto del bot: si sceglie, si toglie e non accetta valori strani', async () => {
  const bot = await make({ eyes: 'felici', color: '#72b8f2', scene: 'oceano' });
  expect(get(bot.id)).toMatchObject({ eyes: 'felici', color: '#72b8f2', scene: 'oceano' });
  const odd = parseBotConfig({ ...CONFIG, eyes: 'x', color: 'red;}', scene: 'url(x)' }) as BotConfig;
  expect([odd.eyes, odd.color, odd.scene]).toEqual([undefined, undefined, undefined]);
  bots.configure(bot.id, odd, ROME);
  expect([get(bot.id).eyes, get(bot.id).color, get(bot.id).scene]).toEqual([undefined, undefined, undefined]);
});

it('da solo usa sempre il modello scelto, anche ai controlli', async () => {
  const bot = await make({ model: 'claude-sonnet-5-6', effort: 'low' });
  says('<nessuna_novita>Tutto uguale</nessuna_novita>');
  await wake(bot.id);
  expect(seen.map((s) => s.body.model)).toEqual(['claude-sonnet-5-6']);
  expect(lastOf(bot.id)).toMatchObject({ quiet: true, text: 'Tutto uguale' });
});
