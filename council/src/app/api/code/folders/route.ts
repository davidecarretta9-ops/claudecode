import { assertCode, browse } from '@/server/code-access';
import { authed } from '@/server/http';

/** Il browser non può dire al server quale cartella hai scelto: la si sceglie da qui. */
export const GET = authed(async (req, userId) => {
  assertCode(req, userId);
  return Response.json(await browse(new URL(req.url).searchParams.get('path')));
});
