import { isTimezone, parseBotConfig } from '@/lib/bots';
import { createBot, summaries, summaryOf } from '@/server/bots';
import { authed, body, HttpError } from '@/server/http';

export const GET = authed(async (_req, userId) => Response.json({ bots: summaries(userId) }));

export const POST = authed(async (req, userId) => {
  const data = await body(req);
  const config = parseBotConfig(data.config);
  if (typeof config === 'string') throw new HttpError(400, config);
  const timezone = isTimezone(data.timezone) ? data.timezone : 'Europe/Rome';
  return Response.json({ bot: summaryOf(await createBot(userId, config, timezone)) });
});
