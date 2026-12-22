import { getUser } from '@/server/db';
import { saveUpload, sweepFiles } from '@/server/files';
import { authed, bytes, HttpError } from '@/server/http';

const MAX_UPLOAD = 60 * 1024 * 1024;

export const POST = authed(async (req, userId) => {
  const raw = await bytes(req, MAX_UPLOAD);
  const form = await new Response(new Uint8Array(raw), {
    headers: { 'Content-Type': req.headers.get('content-type') ?? '' },
  })
    .formData()
    .catch(() => {
      throw new HttpError(400, 'Allegato non valido.');
    });
  sweepFiles();
  return Response.json({ file: await saveUpload(userId, !!getUser(userId)?.demo, form) });
});
