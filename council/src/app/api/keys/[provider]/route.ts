import type { Provider } from '@/lib/types';
import { deleteKeyRow, getUser } from '@/server/db';
import { CouncilError } from '@/server/errors';
import { authed, body, HttpError } from '@/server/http';
import { keyFormatError, loadKey, storeKey } from '@/server/keys';
import { verifyKey } from '@/server/providers';

type Params = { provider: string };

function provider(p: Params): Provider {
  if (p.provider !== 'openai' && p.provider !== 'anthropic') throw new HttpError(404, 'Provider sconosciuto.');
  return p.provider;
}

async function check(name: Provider, key: string) {
  try {
    await verifyKey(name, key);
  } catch (e) {
    if (e instanceof CouncilError) {
      throw new HttpError(
        422,
        e.app.code === 'invalid_key' ? 'Chiave non valida: il provider l’ha rifiutata.' : e.app.message,
      );
    }
    throw e;
  }
}

/** Verifica e salva una chiave. */
export const PUT = authed<Params>(async (req, userId, params) => {
  const name = provider(params);
  const key = String((await body(req)).key ?? '').trim();
  const problem = keyFormatError(name, key);
  if (problem) throw new HttpError(400, problem);
  await check(name, key);
  storeKey(userId, name, key);
  return Response.json({ user: getUser(userId) });
});

/** Verifica di nuovo la chiave già salvata. */
export const POST = authed<Params>(async (_req, userId, params) => {
  const name = provider(params);
  const key = loadKey(userId, name);
  if (!key) throw new HttpError(404, 'Nessuna chiave utilizzabile: inseriscila di nuovo.');
  await check(name, key);
  return Response.json({ ok: true });
});

export const DELETE = authed<Params>(async (_req, userId, params) => {
  deleteKeyRow(userId, provider(params));
  return Response.json({ user: getUser(userId) });
});
