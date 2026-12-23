'use client';

import { useState } from 'react';
import { api, errorText } from '@/lib/api';
import type { User } from '@/lib/types';
import { Access, useMissing } from './Access';
import { Lights } from './Lights';
import { Button, ErrorText, Logo } from './ui';

export function Onboarding({ user, onUser }: { user: User; onUser: (u: User) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { missing, known } = useMissing(user);

  const available = known && missing.length < 2;
  async function finish(demo: boolean) {
    setBusy(true);
    try {
      onUser((await api.updateMe({ onboarded: true, demo })).user);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-dvh max-w-3xl px-5 py-10 sm:py-20">
      <Lights mood="idle" />
      <Logo size={44} animate />
      <h1 className="mt-6 text-[2.2rem] leading-tight font-semibold tracking-[-0.03em]">Collega uno o due modelli</h1>
      <p className="mt-3 max-w-prose text-lg text-muted">
        {user.source === 'plan'
          ? 'Con un abbonamento puoi usare Risposta diretta. Collegali entrambi per far collaborare ChatGPT e Claude.'
          : 'Con una chiave API puoi usare Risposta diretta. Aggiungile entrambe per far collaborare ChatGPT e Claude.'}
      </p>

      <div className="mt-9">
        <Access user={user} onUser={onUser} wide />
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={busy || !available} onClick={() => finish(false)}>
          Inizia
        </Button>
        <Button disabled={busy} onClick={() => finish(true)}>
          Salta e prova in modalità demo
        </Button>
      </div>
      <p className="mt-3 text-sm text-muted">
        La demo mostra una discussione simulata, senza costi. Puoi collegare i due modelli più tardi dalle impostazioni.
      </p>
      <div className="mt-3">
        <ErrorText>{error}</ErrorText>
      </div>
    </main>
  );
}
