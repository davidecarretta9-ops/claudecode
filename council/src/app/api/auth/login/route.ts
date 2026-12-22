import { credentials } from '@/server/credentials';
import { checkPassword, hashPassword } from '@/server/crypto';
import { findCredentials, getUser } from '@/server/db';
import { clearAttempts, HttpError, limitAttempts, open, startLogin } from '@/server/http';

export const POST = open(async (req) => {
  const { email, password } = await credentials(req);
  limitAttempts(`login:${email}`);
  const found = findCredentials(email);
  // Anche se l'email non esiste, o l'account usa solo Google o GitHub, si calcola un hash: i tempi di risposta non rivelano chi è registrato.
  const ok = found?.passwordHash ? await checkPassword(password, found.passwordHash) : (await hashPassword(password), false);
  if (!found || !ok) throw new HttpError(401, 'Email o password non corrette.');
  clearAttempts(`login:${email}`);
  await startLogin(req, found.id);
  return Response.json({ user: getUser(found.id) });
});
