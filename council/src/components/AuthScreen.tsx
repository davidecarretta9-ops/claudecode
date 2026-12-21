'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, errorText } from '@/lib/api';
import { validateCredentials } from '@/lib/validation';
import { Button, ErrorText, IconButton, Logo } from './ui';

const field =
  'h-11 w-full rounded-lg border border-line bg-side px-3 text-base placeholder:text-faint focus:border-faint aria-[invalid=true]:border-danger';

export function AuthScreen({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});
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
          <Social label="Continua con Google">
            <path
              fill="currentColor"
              d="M12.2 10.6v3.1h4.4c-.4 1.9-2 3.1-4.4 3.1a4.8 4.8 0 1 1 3.1-8.4l2.3-2.3A8 8 0 1 0 12.2 20c4.6 0 7.7-3.200 7.700-7.800 0-.6 0-1.100-.2-1.600z"
            />
          </Social>
          <Social label="Continua con GitHub">
            <path
              fill="currentColor"
              d="M12 3a9 9 0 0 0-2.850 17.540c.45.080.61-.2.61-.440v-1.530c-2.500.55-3.030-1.200-3.030-1.200-.41-1.040-1-1.320-1-1.320-.82-.56.060-.55.060-.55.9.060 1.380.93 1.380.93.8 1.380 2.100.98 2.620.75.080-.58.310-.98.570-1.200-2-.23-4.100-1-4.100-4.450 0-.98.35-1.790.93-2.420-.1-.22-.4-1.140.090-2.380 0 0 .75-.240 2.470.92a8.600 8.600 0 0 1 4.500 0c1.710-1.160 2.470-.92 2.470-.92.49 1.240.180 2.160.090 2.380.57.63.92 1.440.92 2.420 0 3.460-2.100 4.220-4.110 4.440.330.280.62.83.62 1.670v2.470c0 .240.160.530.620.440A9 9 0 0 0 12 3z"
            />
          </Social>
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

function Social({ label, children }: { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled
      className="flex h-11 w-full items-center gap-3 rounded-lg border border-line px-3 text-muted"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden>
        {children}
      </svg>
      {label}
      <span className="ml-auto rounded bg-hover px-2 py-0.5 text-sm">Prossimamente</span>
    </button>
  );
}
