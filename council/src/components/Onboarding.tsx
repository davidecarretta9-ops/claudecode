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
      <h1 className="mt-6 text-[2.2rem] leading-tight font-semibold tracking-[-0.03em]">Collega i due modelli</h1>
      <p className="mt-3 max-w-prose text-lg text-muted">
        {user.source === 'plan'
          ? 'Council fa lavorare insieme ChatGPT e Claude con i tuoi abbonamenti. Serve un accesso per ciascuno, una volta sola.'
          : 'Council fa lavorare insieme ChatGPT e Claude, quindi serve una chiave API per ciascuno.'}
      </p>

      <div className="mt-9">
        <Access user={user} onUser={onUser} wide />
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={busy || !known || missing.length > 0} onClick={() => finish(false)}>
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
