import { cookies } from 'next/headers';
import { isSocial } from '@/lib/social';
import { currentUserId, startLogin } from '@/server/http';
import { callbackUrl, fetchProfile, linkUser, resolveUser, SocialError } from '@/server/oauth';
import { backTo, OAUTH_COOKIE, readPending } from '@/server/oauth-session';

/** Google o GitHub rimandano qui il browser dopo l'autorizzazione. */
export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const query = new URL(req.url).searchParams;
  const jar = await cookies();
  const pending = readPending(jar.get(OAUTH_COOKIE)?.value);
  jar.delete({ name: OAUTH_COOKIE, path: '/api/auth/oauth' }); // vale una volta sola

  // `state` prova che la richiesta è partita da questo browser.
  if (!isSocial(provider) || !pending || pending.provider !== provider || query.get('state') !== pending.state) {
    return backTo('scaduto');
  }
  const error = query.get('error');
  if (error) return backTo(error === 'access_denied' ? 'annullato' : 'configurazione');

  try {
    const code = query.get('code');
    if (!code) return backTo('errore');
    const profile = await fetchProfile(provider, code, callbackUrl(req, provider), pending.verifier);
    if (pending.link) {
      if ((await currentUserId()) !== pending.link) return backTo('scaduto');
      linkUser(provider, profile, pending.link);
      return backTo('collegato');
    }
    await startLogin(req, resolveUser(provider, profile));
    return backTo();
  } catch (e) {
    if (!(e instanceof SocialError)) {
      console.error(e);
      return backTo('errore');
    }
    // Nel terminale serve solo il motivo dei problemi tecnici, non quelli legati all'utente.
    if (e.code === 'configurazione' || e.code === 'errore') console.error(`Accesso con ${provider}: ${e.message}`);
    return backTo(e.code);
  }
}
