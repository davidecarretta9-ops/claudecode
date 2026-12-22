import { getFile } from '@/server/db';
import { discard, readPart } from '@/server/files';
import { authed, HttpError } from '@/server/http';

type Params = { id: string };

export const GET = authed<Params>(async (req, userId, { id }) => {
  const part = new URL(req.url).searchParams.get('part') ?? '';
  const found = getFile(userId, id);
  const content = found && readPart(found.file, part);
  if (!content) throw new HttpError(404, 'Allegato non trovato.');
  // Le protezioni per il browser sono in next.config.mjs.
  return new Response(new Uint8Array(content.data), {
    headers: {
      'Content-Type': content.type,
      'Cache-Control': 'private, max-age=31536000, immutable',
      ...(part === 'original' && {
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(found.file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      }),
    },
  });
});

export const DELETE = authed<Params>(async (_req, userId, { id }) => {
  discard(userId, id);
  return Response.json({ ok: true });
});
