import { MAX_VOICE } from '@/lib/attachments';
import { authed, bytes } from '@/server/http';
import { transcribe } from '@/server/transcribe';

export const POST = authed(async (req, userId) =>
  Response.json(await transcribe(userId, await bytes(req, MAX_VOICE), req.signal)),
);
