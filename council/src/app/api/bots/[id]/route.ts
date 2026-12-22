import { isTimezone, MAX_MEMORY, parseBotConfig } from '@/lib/bots';
import { configure, entriesOf, removeBot, setActive, summaryOf } from '@/server/bots';
import { getBot, patchBot } from '@/server/db';
import { authed, body, HttpError } from '@/server/http';

type Params = { id: string };

function find(userId: string, id: string) {
  const bot = getBot(userId, id);
  if (!bot) throw new HttpError(404, 'Bot non trovato.');
  return bot;
}

export const GET = authed<Params>(async (_req, userId, { id }) => {
  const bot = find(userId, id);
  return Response.json({ bot: summaryOf(bot), entries: entriesOf(id) });
});

export const PATCH = authed<Params>(async (req, userId, { id }) => {
  const bot = find(userId, id);
  const data = await body(req);
  // Prima si controlla tutto, poi si salva: una richiesta sbagliata non deve essere applicata a metà.
  const config = data.config === undefined ? null : parseBotConfig(data.config);
  if (typeof config === 'string') throw new HttpError(400, config);
  if (data.memory !== undefined && (typeof data.memory !== 'string' || data.memory.length > MAX_MEMORY)) {
    throw new HttpError(400, `Gli appunti possono avere al massimo ${MAX_MEMORY.toLocaleString('it-IT')} caratteri.`);
  }
  if (config) configure(id, config, isTimezone(data.timezone) ? data.timezone : bot.timezone);
  if (typeof data.memory === 'string') patchBot(id, { memory: data.memory.trim() });
  if (typeof data.active === 'boolean') setActive(id, data.active);
  if (Array.isArray(data.removeReminders)) {
    const gone = new Set(data.removeReminders);
    patchBot(id, (b) => ({ reminders: b.reminders.filter((r) => !gone.has(r.id)) }));
  }
  return Response.json({ bot: summaryOf(find(userId, id)) });
});

export const DELETE = authed<Params>(async (_req, userId, { id }) => {
  find(userId, id);
  removeBot(id);
  return Response.json({ ok: true });
});
