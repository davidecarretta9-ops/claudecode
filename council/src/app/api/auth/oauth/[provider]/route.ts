import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { isSocial } from '@/lib/social';
import { newToken } from '@/server/crypto';
import { getUser, removeIdentity } from '@/server/db';
import { authed, currentUserId, HttpError, isHttps } from '@/server/http';
import { authorizeUrl, callbackUrl } from '@/server/oauth';
import { OAUTH_COOKIE, backTo, type Pending } from '@/server/oauth-session';

type Params = { provider: string };

/** Avvia l'accesso e manda il browser su Google o GitHub. Con `?collega=1` li collega all'utente attuale. */
export async function GET(req: Request, ctx: { params: Promise<Params> }) {
  const { provider } = await ctx.params;
  if (!isSocial(provider)) return backTo('errore');
  try {
    const link = new URL(req.url).searchParams.has('collega') ? await currentUserId() : undefined;
    if (link === null) return backTo('scaduto');

    const pending: Pending = { provider, state: newToken(), verifier: newToken(), link };
    const challenge = createHash('sha256').update(pending.verifier).digest('base64url');
    const url = authorizeUrl(provider, callbackUrl(req, provider), pending.state, challenge);
    (await cookies()).set(OAUTH_COOKIE, JSON.stringify(pending), {
      httpOnly: true,
      sameSite: 'lax', // il ritorno da Google o GitHub è una navigazione da un altro sito
      secure: isHttps(req),
      path: '/api/auth/oauth',
      maxAge: 600,
    });
    return new Response(null, { status: 303, headers: { Location: url } });
  } catch (e) {
    console.error(e);
    return backTo('configurazione');
  }
}

/** Scollega un accesso esterno, purché ne resti un altro. */
export const DELETE = authed<Params>(async (_req, userId, { provider }) => {
  if (!isSocial(provider)) throw new HttpError(404, 'Accesso sconosciuto.');
  const user = getUser(userId)!;
  if (!user.hasPassword && user.socials.every((s) => s === provider)) {
    throw new HttpError(409, 'È il tuo unico modo di accedere: collegane un altro prima di scollegarlo.');
  }
  removeIdentity(provider, userId);
  return Response.json({ user: getUser(userId) });
});
