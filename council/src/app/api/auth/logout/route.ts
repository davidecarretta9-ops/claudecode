import { endLogin, open } from '@/server/http';

export const POST = open(async () => {
  await endLogin();
  return Response.json({ ok: true });
});
