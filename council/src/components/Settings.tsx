'use client';

import { LogOut } from 'lucide-react';
import { useState } from 'react';
import { api, errorText } from '@/lib/api';
import { PROVIDERS } from '@/lib/catalog';
import type { User } from '@/lib/types';
import { KeyField, KeysNotice } from './KeyField';
import { Button, Dialog, ErrorText, Switch } from './ui';

export function Settings({
  user,
  onUser,
  onClose,
}: {
  user: User;
  onUser: (u: User) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState('');

  async function run(fn: () => Promise<void>) {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  }
  const update = (patch: Parameters<typeof api.updateMe>[0]) =>
    run(async () => onUser((await api.updateMe(patch)).user));

  return (
    <Dialog title="Impostazioni" width="max-w-xl" onClose={onClose}>
      <div className="space-y-8">
        <section>
          <h3 className="mb-2 font-semibold">Profilo</h3>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 truncate text-muted">{user.email}</span>
            <Button
              onClick={() =>
                run(async () => {
                  await api.logout();
                  window.location.assign('/');
                })
              }
            >
              <LogOut size={16} /> Esci
            </Button>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="font-semibold">Chiavi API</h3>
          {PROVIDERS.map((p) => (
            <KeyField key={p} provider={p} user={user} onUser={onUser} />
          ))}
          <KeysNotice />
        </section>

        <section>
          <h3 className="mb-1 font-semibold">Preferenze</h3>
          <Switch
            label="Modalità demo"
            hint="Risposte simulate, senza usare le chiavi e senza costi."
            checked={user.demo}
            onChange={(demo) => update({ demo })}
          />
          <Switch
            label="Mostra tempo, token e costi"
            hint="Una riga sotto ogni risposta. I costi sono una stima."
            checked={user.showMetrics}
            onChange={(showMetrics) => update({ showMetrics })}
          />
        </section>
        <ErrorText>{error}</ErrorText>
      </div>
    </Dialog>
  );
}
