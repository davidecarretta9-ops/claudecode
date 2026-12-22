import { cookies } from 'next/headers';
import { createLogin, deleteLogin, findLogin } from './db';
import { newToken, sha256 } from './crypto';

const COOKIE = 'council_session';
const THIRTY_DAYS = 30 * 24 * 3600;

export const fail = (status: number, message: string) => Response.json({ error: message }, { status });

/** Errore che diventa una risposta HTTP leggibile dall'interfaccia. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** ID dell'utente collegato, oppure null. */
export async function currentUserId(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  return token ? findLogin(sha256(token)) : null;
}

export const isHttps = (req: Request) =>
  (req.headers.get('x-forwarded-proto') ?? new URL(req.url).protocol).startsWith('https');

export async function startLogin(req: Request, userId: string) {
  const token = newToken();
  // Nel database finisce solo l'impronta del token.
  createLogin(sha256(token), userId, Date.now() + THIRTY_DAYS * 1000);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(req),
    path: '/',
    maxAge: THIRTY_DAYS,
  });
}

export async function endLogin() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) deleteLogin(sha256(token));
  jar.delete(COOKIE);
}

type Ctx<P> = { params: Promise<P> };

/** Le modifiche devono arrivare dalle nostre pagine, non da altri siti. */
function assertSameOrigin(req: Request) {
  if (req.method === 'GET') return;
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  // Alcuni browser mandano `null`, che non è un indirizzo.
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) throw new HttpError(403, 'Richiesta non consentita.');
}

async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    console.error(e);
    return fail(500, 'Errore interno. Riprova tra poco.');
  }
}

/** Route pubblica. */
export const open = (fn: (req: Request) => Promise<Response>) => (req: Request) =>
  guard(async () => {
    assertSameOrigin(req);
    return fn(req);
  });

/** Route riservata agli utenti collegati. */
export const authed =
  <P = Record<string, never>>(fn: (req: Request, userId: string, params: P) => Promise<Response>) =>
  (req: Request, ctx: Ctx<P>) =>
    guard(async () => {
      assertSameOrigin(req);
      const userId = await currentUserId();
      if (!userId) throw new HttpError(401, 'Sessione scaduta. Accedi di nuovo.');
      return fn(req, userId, await ctx.params);
    });

export async function body(req: Request): Promise<Record<string, unknown>> {
  const data = await req.json().catch(() => null);
  if (!data || typeof data !== 'object') throw new HttpError(400, 'Richiesta non valida.');
  return data as Record<string, unknown>;
}

/** Corpo della richiesta così com'è. Si ferma appena supera `max`, senza fidarsi della dimensione dichiarata. */
export async function bytes(req: Request, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, 'Il file è troppo grande.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// ---------- Limite ai tentativi di accesso ----------

const attempts = new Map<string, { count: number; until: number }>();

export function limitAttempts(key: string, max = 10, windowMs = 10 * 60_000) {
  const now = Date.now();
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  const a = attempts.get(key);
  if (!a || a.until < now) attempts.set(key, { count: 1, until: now + windowMs });
  else if (++a.count > max) throw new HttpError(429, 'Troppi tentativi. Riprova tra qualche minuto.');
}
export const clearAttempts = (key: string) => attempts.delete(key);
