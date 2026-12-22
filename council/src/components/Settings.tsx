'use client';

import { LogOut } from 'lucide-react';
import { useState } from 'react';
import { api, errorText } from '@/lib/api';
import { SOCIAL_NAME, SOCIAL_NOTICE, SOCIALS, type NoticeCode, type Social } from '@/lib/social';
import type { User } from '@/lib/types';
import { Access } from './Access';
import { CloudLinks } from './CloudLinks';
import { SocialIcon } from './SocialIcon';
import { Button, Dialog, ErrorText, Switch } from './ui';

export function Settings({
  user,
  socials,
  notice,
  onUser,
  onClose,
}: {
  user: User;
  socials: Record<Social, boolean>;
  notice: NoticeCode | null;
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
      <div className="space-y-9">
        <section>
          <h3 className="mb-2 text-[17px] font-semibold">Profilo</h3>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[17px] text-muted">{user.email}</span>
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

        <section>
          <h3 className="mb-1 text-[17px] font-semibold">Accesso rapido</h3>
          <ul className="divide-y divide-line">
            {SOCIALS.map((p) => {
              const linked = user.socials.includes(p);
              return (
                <li key={p} className="flex min-h-16 items-center gap-3.5 py-2.5">
                  <SocialIcon social={p} />
                  <span className="flex-1">
                    {SOCIAL_NAME[p]}
                    <span className="block text-sm text-muted">
                      {linked ? 'Collegato' : socials[p] ? 'Non collegato' : 'Da configurare sul server'}
                    </span>
                  </span>
                  {linked ? (
                    <Button onClick={() => run(async () => onUser((await api.unlinkSocial(p)).user))}>Scollega</Button>
                  ) : (
                    socials[p] && (
                      <Button onClick={() => window.location.assign(`/api/auth/oauth/${p}?collega=1`)}>Collega</Button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          {notice && (
            <p role="status" className="mt-1 text-sm text-muted">
              {SOCIAL_NOTICE[notice]}
            </p>
          )}
          <ErrorText>{error}</ErrorText>
        </section>

        <section className="space-y-3">
          <h3 className="text-[17px] font-semibold">{user.canPlan ? 'Come usare ChatGPT e Claude' : 'Chiavi API'}</h3>
          <Access user={user} onUser={onUser} />
        </section>

        <CloudLinks />

        <section>
          <h3 className="mb-1 text-[17px] font-semibold">Preferenze</h3>
          <Switch
            label="Modalità demo"
            hint="Risposte simulate, senza usare i modelli veri e senza costi."
            checked={user.demo}
            onChange={(demo) => update({ demo })}
          />
          <Switch
            label={user.source === 'plan' ? 'Mostra tempo e token' : 'Mostra tempo, token e costi'}
            hint={user.source === 'plan' ? 'Sotto ogni risposta e nella barra laterale. Con gli abbonamenti non c’è un costo a consumo.' : 'Sotto ogni risposta e nella barra laterale. I costi sono una stima.'}
            checked={user.showMetrics}
            onChange={(showMetrics) => update({ showMetrics })}
          />
        </section>
      </div>
    </Dialog>
  );
}
