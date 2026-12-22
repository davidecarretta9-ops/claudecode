import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createUser, findCredentials, findIdentity, getUser, removeIdentity } from '@/server/db';
import { authorizeUrl, callbackUrl, enabledSocials, fetchProfile, linkUser, resolveUser } from '@/server/oauth';
import { readPending } from '@/server/oauth-session';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'council-'));
  process.env.COUNCIL_DATA_DIR = dir;
  process.env.GOOGLE_CLIENT_ID = 'g-id';
  process.env.GOOGLE_CLIENT_SECRET = 'g-secret';
  process.env.GITHUB_CLIENT_ID = 'h-id';
  process.env.GITHUB_CLIENT_SECRET = 'h-secret';
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Risposte finte dei due siti; registra le richieste ricevute. */
function stub(routes: Record<string, unknown>, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (!(url in routes)) throw new Error(`richiesta inattesa: ${url}`);
    return Response.json(routes[url], { status });
  });
  return calls;
}

const G_TOKEN = 'https://oauth2.googleapis.com/token';
const G_USER = 'https://openidconnect.googleapis.com/v1/userinfo';
const H_TOKEN = 'https://github.com/login/oauth/access_token';
const H_USER = 'https://api.github.com/user';
const H_EMAILS = 'https://api.github.com/user/emails';

describe('indirizzi', () => {
  it('chiede solo email e identità, con state e PKCE', () => {
    const q = new URL(authorizeUrl('google', 'http://localhost:3000/x', 'st', 'ch')).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      client_id: 'g-id',
      redirect_uri: 'http://localhost:3000/x',
      scope: 'openid email',
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    });
    expect(authorizeUrl('google', 'http://localhost:3000/x', 'st', 'ch')).not.toContain('g-secret');
  });

  it('usa COUNCIL_URL se presente, altrimenti l’indirizzo della richiesta', () => {
    const req = new Request('http://localhost:3000/api', { headers: { host: 'localhost:3000' } });
    expect(callbackUrl(req, 'github')).toBe('http://localhost:3000/api/auth/oauth/github/callback');
    vi.stubEnv('COUNCIL_URL', 'https://council.esempio.it/');
    expect(callbackUrl(req, 'github')).toBe('https://council.esempio.it/api/auth/oauth/github/callback');
  });

  it('senza ID e segreto l’accesso risulta disattivato', () => {
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(enabledSocials()).toEqual({ google: false, github: true });
  });

  it('ignora un cookie rovinato', () => {
    for (const raw of [undefined, '', 'x', 'null', '{}']) expect(readPending(raw)).toBeNull();
  });
});

describe('profilo', () => {
  it('Google: scambia il codice e legge l’email verificata', async () => {
    const calls = stub({ [G_TOKEN]: { access_token: 't' }, [G_USER]: { sub: '1', email: 'A@B.it', email_verified: true } });
    expect(await fetchProfile('google', 'cod', 'http://x/cb', 'ver')).toEqual({ subject: '1', email: 'a@b.it' });
    expect(Object.fromEntries(calls[0].init.body as URLSearchParams)).toMatchObject({
      code: 'cod',
      code_verifier: 'ver',
      client_secret: 'g-secret',
      redirect_uri: 'http://x/cb',
    });
  });

  it('GitHub: prende solo l’email principale e verificata', async () => {
    stub({
      [H_TOKEN]: { access_token: 't' },
      [H_USER]: { id: 7, email: 'pubblica@x.it' },
      [H_EMAILS]: [
        { email: 'altra@x.it', primary: false, verified: true },
        { email: 'vera@x.it', primary: true, verified: true },
      ],
    });
    expect(await fetchProfile('github', 'c', 'http://x', 'v')).toEqual({ subject: '7', email: 'vera@x.it' });
  });

  it('rifiuta un’email non verificata', async () => {
    stub({ [G_TOKEN]: { access_token: 't' }, [G_USER]: { sub: '1', email: 'a@b.it', email_verified: false } });
    await expect(fetchProfile('google', 'c', 'http://x', 'v')).rejects.toMatchObject({ code: 'email-non-verificata' });
    stub({
      [H_TOKEN]: { access_token: 't' },
      [H_USER]: { id: 7 },
      [H_EMAILS]: [{ email: 'a@b.it', primary: true, verified: false }],
    });
    await expect(fetchProfile('github', 'c', 'http://x', 'v')).rejects.toMatchObject({ code: 'email-non-verificata' });
  });

  it('distingue una configurazione sbagliata da un guasto', async () => {
    stub({ [H_TOKEN]: { error: 'incorrect_client_credentials' } }); // GitHub risponde 200
    await expect(fetchProfile('github', 'c', 'http://x', 'v')).rejects.toMatchObject({ code: 'configurazione' });
    stub({ [G_TOKEN]: { error: 'invalid_client' } }, 401);
    await expect(fetchProfile('google', 'c', 'http://x', 'v')).rejects.toMatchObject({ code: 'configurazione' });
    stub({ [G_TOKEN]: { error: 'invalid_grant' } }, 400);
    await expect(fetchProfile('google', 'c', 'http://x', 'v')).rejects.toMatchObject({ code: 'errore' });
  });
});

describe('utenti', () => {
  it('crea l’utente la prima volta e lo ritrova anche se cambia email', () => {
    const id = resolveUser('google', { subject: 'u1', email: 'uno@x.it' });
    expect(resolveUser('google', { subject: 'u1', email: 'nuova@x.it' })).toBe(id);
    expect(getUser(id)).toMatchObject({ email: 'uno@x.it', hasPassword: false, socials: ['google'] });
  });

  it('unisce Google e GitHub con la stessa email verificata', () => {
    const id = resolveUser('google', { subject: 'u2', email: 'due@x.it' });
    expect(resolveUser('github', { subject: 'h2', email: 'due@x.it' })).toBe(id);
    expect(getUser(id)!.socials.sort()).toEqual(['github', 'google']);
  });

  it('non entra da solo in un account con password', () => {
    createUser('pw', 'tre@x.it', 'hash');
    expect(() => resolveUser('google', { subject: 'u3', email: 'tre@x.it' })).toThrow(/email-esistente/);
    expect(findIdentity('google', 'u3')).toBeNull();
    linkUser('google', { subject: 'u3', email: 'diversa@x.it' }, 'pw');
    expect(resolveUser('google', { subject: 'u3', email: 'diversa@x.it' })).toBe('pw');
    expect(findCredentials('diversa@x.it')).toBeNull();
  });

  it('non collega lo stesso account esterno a due utenti', () => {
    createUser('pw2', 'quattro@x.it', 'hash');
    expect(() => linkUser('google', { subject: 'u3', email: 'x@x.it' }, 'pw2')).toThrow(/gia-usato/);
    removeIdentity('google', 'pw');
    linkUser('google', { subject: 'u3', email: 'x@x.it' }, 'pw2');
    expect(findIdentity('google', 'u3')).toBe('pw2');
  });
});
