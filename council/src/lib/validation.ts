/** Stesse regole nel modulo di accesso e sul server. */
export function validateCredentials(email: string, password: string): { email?: string; password?: string } {
  const errors: { email?: string; password?: string } = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) || email.length > 254) {
    errors.email = 'Inserisci un indirizzo email valido.';
  }
  if (password.length < 8) errors.password = 'La password deve avere almeno 8 caratteri.';
  else if (password.length > 200) errors.password = 'La password è troppo lunga.';
  return errors;
}

export const MAX_QUESTION = 200_000;
