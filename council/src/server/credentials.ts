import { validateCredentials } from '@/lib/validation';
import { body, HttpError } from './http';

export async function credentials(req: Request): Promise<{ email: string; password: string }> {
  const data = await body(req);
  const email = String(data.email ?? '').trim().toLowerCase();
  const password = String(data.password ?? '');
  const errors = validateCredentials(email, password);
  const message = errors.email ?? errors.password;
  if (message) throw new HttpError(400, message);
  return { email, password };
}
