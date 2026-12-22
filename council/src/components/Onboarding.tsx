'use client';

import { useState } from 'react';
import { api, errorText } from '@/lib/api';
import { PROVIDERS } from '@/lib/catalog';
import type { User } from '@/lib/types';
import { KeyField, KeysNotice } from './KeyField';
import { Lights } from './Lights';
import { Button, ErrorText, Logo } from './ui';

export function Onboarding({ user, onUser }: { user: User; onUser: (u: User) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const missing = PROVIDERS.filter((p) => !user.keys[p]).length;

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
        Council fa discutere ChatGPT e Claude, quindi serve una chiave API per ciascuno.
      </p>

      <div className="mt-9 grid gap-4 md:grid-cols-2">
        {PROVIDERS.map((p) => (
          <KeyField key={p} provider={p} user={user} onUser={onUser} />
        ))}
      </div>

      <div className="mt-6 max-w-prose">
        <KeysNotice />
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={busy || missing > 0} onClick={() => finish(false)}>
          Inizia
        </Button>
        <Button disabled={busy} onClick={() => finish(true)}>
          Salta e prova in modalità demo
        </Button>
      </div>
      <p className="mt-3 text-sm text-muted">
        La demo mostra una discussione simulata, senza chiavi e senza costi. Puoi collegare le chiavi più tardi dalle
        impostazioni.
      </p>
      <div className="mt-3">
        <ErrorText>{error}</ErrorText>
      </div>
    </main>
  );
}
