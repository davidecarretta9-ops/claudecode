import { randomUUID } from 'node:crypto';
import type { NoticeCode, Social } from '@/lib/social';
import { addIdentity, createUser, findCredentials, findIdentity } from './db';

// Accesso con Google e GitHub: flusso OAuth "authorization code" con state e PKCE.

interface Endpoint {
  authorize: string;
  token: string;
  scope: string;
  extra?: Record<string, string>;
}

const ENDPOINTS: Record<Social, Endpoint> = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email',
    extra: { prompt: 'select_account' },
  },
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: 'user:email',
  },
};

/** Problema previsto: `code` è il messaggio da mostrare all'utente. */
export class SocialError extends Error {
  constructor(
    readonly code: NoticeCode,
    detail = '',
  ) {
    super(`${code} ${detail}`);
  }
}

function clientOf(p: Social): { id: string; secret: string } | null {
  const id = (p === 'google' ? process.env.GOOGLE_CLIENT_ID : process.env.GITHUB_CLIENT_ID)?.trim();
  const secret = (p === 'google' ? process.env.GOOGLE_CLIENT_SECRET : process.env.GITHUB_CLIENT_SECRET)?.trim();
  return id && secret ? { id, secret } : null;
}

/** Quali accessi esterni sono configurati: gli altri restano disattivati nell'interfaccia. */
export const enabledSocials = (): Record<Social, boolean> => ({
  google: !!clientOf('google'),
  github: !!clientOf('github'),
});

/** Deve coincidere con l'indirizzo registrato su Google e GitHub. */
export function callbackUrl(req: Request, p: Social): string {
  let origin = process.env.COUNCIL_URL?.trim().replace(/\/+$/, '');
  if (!origin) {
    const url = new URL(req.url);
    const proto = req.headers.get('x-forwarded-proto')?.split(',')[0] ?? url.protocol.replace(':', '');
    origin = `${proto}://${req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? url.host}`;
  }
  return `${origin}/api/auth/oauth/${p}/callback`;
}

export function authorizeUrl(p: Social, redirectUri: string, state: string, challenge: string): string {
  const client = clientOf(p);
  if (!client) throw new SocialError('configurazione', `${p} non configurato`);
  const url = new URL(ENDPOINTS[p].authorize);
  url.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: ENDPOINTS[p].scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...ENDPOINTS[p].extra,
  }).toString();
  return url.toString();
}

async function json(url: string, init: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000), cache: 'no-store' });
  const data = await res.json().catch(() => null);
  // GitHub risponde 200 anche in caso di errore, con il motivo nel campo `error`.
  const error = data && typeof data === 'object' && !Array.isArray(data) ? data.error : undefined;
  if (!res.ok || error || !data) {
    const reason = typeof error === 'string' ? error : `HTTP ${res.status}`;
    const setup = ['invalid_client', 'incorrect_client_credentials', 'redirect_uri_mismatch', 'unauthorized_client', 'Not Found'];
    throw new SocialError(setup.includes(reason) ? 'configurazione' : 'errore', `${new URL(url).host}: ${reason}`);
  }
  return data;
}

export interface Profile {
  /** Identificativo stabile: l'email può cambiare, questo no. */
  subject: string;
  email: string;
}

/** Scambia il codice ricevuto con il profilo. Il token serve solo qui e non viene conservato. */
export async function fetchProfile(p: Social, code: string, redirectUri: string, verifier: string): Promise<Profile> {
  const client = clientOf(p);
  if (!client) throw new SocialError('configurazione', `${p} non configurato`);
  const { access_token: token } = await json(ENDPOINTS[p].token, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.id,
      client_secret: client.secret,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  if (typeof token !== 'string') throw new SocialError('errore', 'token assente');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'Council' };

  let subject: unknown;
  let email: unknown;
  if (p === 'google') {
    const me = await json('https://openidconnect.googleapis.com/v1/userinfo', { headers });
    subject = me.sub;
    if (me.email_verified === true) email = me.email;
  } else {
    const [me, emails] = await Promise.all([
      json('https://api.github.com/user', { headers }),
      json('https://api.github.com/user/emails', { headers }),
    ]);
    subject = me.id;
    if (Array.isArray(emails)) email = emails.find((e) => e.primary && e.verified)?.email;
  }
  if (!subject) throw new SocialError('errore', 'profilo senza identificativo');
  if (typeof email !== 'string' || !email) throw new SocialError('email-non-verificata');
  return { subject: String(subject), email: email.trim().toLowerCase() };
}

/** Trova o crea l'utente che corrisponde al profilo esterno. */
export function resolveUser(p: Social, profile: Profile): string {
  const known = findIdentity(p, profile.subject);
  if (known) return known;

  const existing = findCredentials(profile.email);
  if (existing?.passwordHash) {
    // Council non verifica le email di chi si registra con la password. Unire i due account
    // in automatico permetterebbe a chi ha usato l'email di un altro di entrare nel suo.
    throw new SocialError('email-esistente');
  }
  // Un account senza password è nato da un accesso esterno, quindi la sua email era verificata.
  const id = existing?.id ?? randomUUID();
  if (!existing) createUser(id, profile.email, '');
  if (!addIdentity(p, profile.subject, id)) throw new SocialError('gia-usato');
  return id;
}

/** Collega un accesso esterno a un utente che ha già fatto l'accesso. */
export function linkUser(p: Social, profile: Profile, userId: string) {
  const known = findIdentity(p, profile.subject);
  if (known === userId) return;
  if (known || !addIdentity(p, profile.subject, userId)) throw new SocialError('gia-usato');
}
