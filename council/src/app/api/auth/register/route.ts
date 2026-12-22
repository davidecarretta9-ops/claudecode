import { randomUUID } from 'node:crypto';
import { credentials } from '@/server/credentials';
import { hashPassword } from '@/server/crypto';
import { createUser, getUser } from '@/server/db';
import { HttpError, limitAttempts, open, startLogin } from '@/server/http';

export const POST = open(async (req) => {
  const { email, password } = await credentials(req);
  limitAttempts('register', 50);
  const id = randomUUID();
  if (!createUser(id, email, await hashPassword(password))) {
    throw new HttpError(409, 'Esiste già un account con questa email. Accedi nel modo che hai usato la prima volta.');
  }
  await startLogin(req, id);
  return Response.json({ user: getUser(id) });
});
