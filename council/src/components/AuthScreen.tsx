'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, errorText } from '@/lib/api';
import { SOCIAL_NAME, SOCIAL_NOTICE, SOCIALS, type NoticeCode, type Social } from '@/lib/social';
import { validateCredentials } from '@/lib/validation';
import { SocialIcon } from './SocialIcon';
import { Button, ErrorText, IconButton, Logo } from './ui';

const field =
  'h-11 w-full rounded-lg border border-line bg-side px-3 text-base placeholder:text-faint focus:border-faint aria-[invalid=true]:border-danger';

export function AuthScreen({
  socials,
  notice,
  onDone,
}: {
  socials: Record<Social, boolean>;
  notice: NoticeCode | null;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>(
    notice ? { form: SOCIAL_NOTICE[notice] } : {},
  );
  const [busy, setBusy] = useState(false);
  const register = mode === 'register';

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = validateCredentials(email, password);
    setErrors(found);
    if (found.email || found.password) return;
    setBusy(true);
    try {
      await api[mode](email, password);
      onDone();
    } catch (err) {
      setErrors({ form: errorText(err) });
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="w-full max-w-[22rem]">
        <Logo size={52} animate />
        <h1 className="mt-6 text-[1.7rem] leading-tight font-semibold">
          {register ? 'Crea il tuo account' : 'Accedi a Council'}
        </h1>
        <p className="mt-2 text-muted">ChatGPT e Claude ne discutono tra loro, tu ricevi una risposta sola.</p>

        <form onSubmit={submit} noValidate className="mt-8 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="email" className="text-sm font-medium">
              Email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              autoFocus
              className={field}
              placeholder="nome@esempio.it"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={!!errors.email}
              aria-describedby="email-error"
            />
            <ErrorText id="email-error">{errors.email}</ErrorText>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="password" className="text-sm font-medium">
              Password
            </label>
            <div className="relative">
              <input
                id="password"
                type={show ? 'text' : 'password'}
                autoComplete={register ? 'new-password' : 'current-password'}
                className={`${field} pr-11`}
                placeholder={register ? 'Almeno 8 caratteri' : ''}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={!!errors.password}
                aria-describedby="password-error"
              />
              <IconButton
                label={show ? 'Nascondi password' : 'Mostra password'}
                className="absolute top-1 right-1"
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </IconButton>
            </div>
            <ErrorText id="password-error">{errors.password}</ErrorText>
          </div>

          <ErrorText>{errors.form}</ErrorText>
          <Button type="submit" variant="primary" className="h-11 w-full" disabled={busy}>
            {busy ? 'Un momento…' : register ? 'Crea account' : 'Accedi'}
          </Button>
        </form>

        <div className="my-6 flex items-center gap-3 text-sm text-faint">
          <span className="h-px flex-1 bg-line" />
          oppure
          <span className="h-px flex-1 bg-line" />
        </div>

        <div className="space-y-2">
          {SOCIALS.map((p) => (
            <SocialButton key={p} social={p} enabled={socials[p]} />
          ))}
        </div>

        <p className="mt-8 text-muted">
          {register ? 'Hai già un account?' : 'Non hai un account?'}{' '}
          <button
            type="button"
            className="font-medium text-text underline underline-offset-4"
            onClick={() => {
              setMode(register ? 'login' : 'register');
              setErrors({});
            }}
          >
            {register ? 'Accedi' : 'Creane uno'}
          </button>
        </p>
      </div>
    </main>
  );
}

/** È un link e non una chiamata in pagina: porta il browser sul sito di Google o GitHub. */
function SocialButton({ social, enabled }: { social: Social; enabled: boolean }) {
  const style = 'flex h-11 w-full items-center gap-3 rounded-lg border border-line px-3';
  const label = `Continua con ${SOCIAL_NAME[social]}`;
  return enabled ? (
    <a href={`/api/auth/oauth/${social}`} className={`${style} font-medium transition-colors hover:bg-hover`}>
      <SocialIcon social={social} /> {label}
    </a>
  ) : (
    <button type="button" disabled className={`${style} text-muted`}>
      <SocialIcon social={social} /> {label}
      <span className="ml-auto rounded bg-hover px-2 py-0.5 text-sm">Da configurare</span>
    </button>
  );
}
