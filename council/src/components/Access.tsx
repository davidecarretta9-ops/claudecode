'use client';

import { useState } from 'react';
import { api, errorText } from '@/lib/api';
import { COMPANY_NAME, PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import { PLAN_LOGIN, PLAN_LOGOUT, type PlanState } from '@/lib/plan';
import type { Provider, Source, User } from '@/lib/types';
import { CopyButton, LinkHead } from './CloudLinks';
import { Segmented } from './form';
import { KeyField, KeysNotice } from './KeyField';
import { shared } from './shared';
import { Button, ErrorText, Mark } from './ui';

const plan = shared(() => api.plan().then((r) => r.links));

/** Chi manca all'appello per lavorare. `known` è falso finché non si conosce lo stato degli abbonamenti. */
export function useMissing(user: User, team: Provider[] = PROVIDERS): { missing: Provider[]; known: boolean } {
  const onPlan = !user.demo && user.source === 'plan';
  const { value } = plan.use(onPlan);
  if (user.demo) return { missing: [], known: true };
  if (user.apiConfirmationRequired) return { missing: team, known: true };
  if (onPlan) return { missing: value ? team.filter((p) => value[p] !== 'ready') : [], known: !!value };
  return { missing: team.filter((p) => !user.keys[p]), known: true };
}

/** Avviso nelle finestre di configurazione. */
export function MissingNotice({ user, team, className }: { user: User; team?: Provider[]; className?: string }) {
  const { missing } = useMissing(user, team);
  if (!missing.length) return null;
  if (user.apiConfirmationRequired) return <p className={className}>Conferma l’uso delle API a consumo nelle impostazioni.</p>;
  const names = (of: Record<Provider, string>) => missing.map((p) => of[p]).join(' e ');
  const both = missing.length > 1;
  return (
    <p className={`rounded-2xl bg-fill-strong px-4 py-3 text-[15px] ${className ?? ''}`}>
      {user.source === 'plan'
        ? `${names(PROVIDER_NAME)} non ${both ? 'sono collegati' : 'è collegato'} al tuo abbonamento. Le istruzioni sono nelle impostazioni.`
        : both
          ? `Mancano le chiavi API di ${names(COMPANY_NAME)}: aggiungile dalle impostazioni.`
          : `Manca la chiave API di ${names(COMPANY_NAME)}: aggiungila dalle impostazioni.`}
    </p>
  );
}

/** Scelta tra abbonamenti e chiavi API, con quello che serve per collegare i due modelli. */
export function Access({ user, onUser, wide }: { user: User; onUser: (u: User) => void; /** Le due schede affiancate. */ wide?: boolean }) {
  const [error, setError] = useState('');
  const choose = async (source: Source) => {
    setError('');
    try {
      onUser((await api.updateMe({ source })).user);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const cards = wide ? 'grid items-start gap-4 md:grid-cols-2' : 'space-y-3';
  return (
    <div className="space-y-4">
      {user.apiConfirmationRequired && (
        <div className="space-y-3 rounded-2xl bg-fill-strong p-4" role="status">
          <p>Le chiamate a pagamento sono sospese. Se confermi, la chat, i bot automatici e Code in locale potranno usare le chiavi API salvate e il relativo credito.</p>
          <Button onClick={() => void choose('api')}>Conferma l’uso delle API a consumo</Button>
        </div>
      )}
      {user.canPlan && (
        <Segmented
          label="Come usare i modelli"
          value={user.source}
          onChange={(s) => void choose(s as Source)}
          options={[
            { id: 'plan', label: 'Abbonamenti' },
            { id: 'api', label: 'Chiavi API' },
          ]}
        />
      )}
      {user.planElsewhere && (
        <div className="space-y-2 rounded-2xl bg-fill-strong px-4 py-3 text-[15px]">
          <p>
            <strong className="font-semibold">Vuoi usare i tuoi abbonamenti?</strong> Su questo Council può farlo solo il proprietario, di
            solito il primo account creato. Tu sei in un altro account.
          </p>
          <p>
            Esci ed entra con quello. Se Council è tuo, puoi anche aggiungere <code>COUNCIL_OWNER=</code> seguito dall’email di questo
            account al file <code>.env.local</code>, nella cartella di Council, e riavviare.
          </p>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {user.source === 'plan' ? (
        <PlanCards className={cards} />
      ) : (
        <>
          <div className={cards}>
            {PROVIDERS.map((p) => (
              <KeyField key={p} provider={p} user={user} onUser={onUser} />
            ))}
          </div>
          <KeysNotice canPlan={user.canPlan} />
        </>
      )}
    </div>
  );
}

function PlanCards({ className }: { className: string }) {
  const { value, error, refresh } = plan.use();
  const [busy, setBusy] = useState(false);
  const check = () => {
    setBusy(true);
    void refresh().finally(() => setBusy(false));
  };
  return (
    <>
      <ErrorText>{error?.message}</ErrorText>
      <div className={className} aria-busy={busy || !value}>
        {PROVIDERS.map((p) => (
          <section key={p} className="pane rounded-3xl p-5">
            <LinkHead icon={<Mark provider={p} size={22} />} name={PROVIDER_NAME[p]} on={value?.[p] === 'ready'} />
            <div className="mt-2.5 space-y-3 text-[15px] text-muted">
              {value ? <PlanStatus provider={p} state={value[p]} /> : <p>Controllo il collegamento…</p>}
              {value && value[p] !== 'ready' && (
                <Button disabled={busy} onClick={check}>
                  {busy ? 'Controllo…' : 'Ricontrolla'}
                </Button>
              )}
            </div>
          </section>
        ))}
      </div>
      <div className="space-y-2 text-[15px] text-muted">
        <p>
          <strong className="font-semibold text-text">È compreso nei tuoi abbonamenti.</strong> Council usa i programmi ufficiali Claude Code e
          Codex sul tuo computer, con l’accesso che fai tu. Valgono i limiti di utilizzo dei tuoi piani: lavorando insieme, i due modelli li
          consumano più in fretta di una chat normale. Oltre il limite paghi solo se hai attivato l’uso extra sui loro siti.
        </p>
        <p>Council non vede le tue password e non salva i tuoi accessi. Con gli abbonamenti non si può trascrivere la voce di audio e video.</p>
      </div>
    </>
  );
}



function PlanStatus({ provider, state }: { provider: Provider; state: PlanState }) {
  if (state === 'ready') {
    return (
      <p>
        Usa il tuo abbonamento. Per uscire: <CopyButton text={PLAN_LOGOUT[provider]} label={PLAN_LOGOUT[provider]} mono />
      </p>
    );
  }
  if (state === 'missing') return <p>Il programma non è installato. Esegui npm install nella cartella di Council e riavvia.</p>;
  return (
    <>
      {state === 'other' && <p>È collegato in un modo che si paga a consumo. Rifai l’accesso con l’abbonamento.</p>}
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>Apri il terminale nella cartella di Council.</li>
        <li>
          Esegui <CopyButton text={PLAN_LOGIN[provider]} label={PLAN_LOGIN[provider]} mono />
        </li>
        <li>Si apre il browser: accedi con il tuo account {PROVIDER_NAME[provider]}.</li>
      </ol>
    </>
  );
}
