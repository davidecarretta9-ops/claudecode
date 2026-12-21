'use client';

import { Check, ExternalLink, Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, errorText } from '@/lib/api';
import { COMPANY_NAME, PROVIDER_NAME } from '@/lib/catalog';
import type { Provider, User } from '@/lib/types';
import { Button, ErrorText, IconButton, Mark } from './ui';

const KEYS_PAGE: Record<Provider, string> = {
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://platform.claude.com/settings/keys',
};

/** Collega, verifica, sostituisce o revoca la chiave di un provider. */
export function KeyField({
  provider,
  user,
  onUser,
}: {
  provider: Provider;
  user: User;
  onUser: (u: User) => void;
}) {
  const saved = user.keys[provider];
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      onUser((await api.saveKey(provider, key)).user);
      setKey('');
      setShow(false);
      setEditing(false);
    });
  };

  const id = `key-${provider}`;
  return (
    <section className="rounded-xl border border-line p-4" aria-labelledby={`${id}-title`}>
      <div className="flex items-center gap-2.5">
        <Mark provider={provider} size={22} />
        <h3 id={`${id}-title`} className="font-semibold">
          {COMPANY_NAME[provider]} <span className="font-normal text-muted">({PROVIDER_NAME[provider]})</span>
        </h3>
      </div>

      {saved && !editing ? (
        <>
          <p className="mt-3 flex items-center gap-2 text-[15px]">
            <Check size={17} className="shrink-0" /> Collegata, termina con{' '}
            <span className="font-mono">{saved.last4}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api.checkKey(provider);
                  setNote('La chiave funziona.');
                })
              }
            >
              {busy ? 'Verifica in corso…' : 'Verifica'}
            </Button>
            <Button disabled={busy} onClick={() => setEditing(true)}>
              Sostituisci
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => run(async () => onUser((await api.removeKey(provider)).user))}
            >
              Rimuovi
            </Button>
          </div>
        </>
      ) : (
        <form onSubmit={save} className="mt-3 space-y-3">
          <label htmlFor={id} className="sr-only">
            Chiave API di {COMPANY_NAME[provider]}
          </label>
          <div className="relative">
            <input
              id={id}
              type={show ? 'text' : 'password'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={provider === 'openai' ? 'sk-…' : 'sk-ant-…'}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error}
              aria-describedby={`${id}-error`}
              className="h-11 w-full rounded-lg border border-line bg-side pr-11 pl-3 font-mono text-[15px] placeholder:text-faint focus:border-faint aria-[invalid=true]:border-danger"
            />
            <IconButton
              label={show ? 'Nascondi chiave' : 'Mostra chiave'}
              className="absolute top-1 right-1"
              onClick={() => setShow(!show)}
            >
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </IconButton>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={busy || !key.trim()}>
              {busy ? 'Verifica in corso…' : 'Verifica e collega'}
            </Button>
            {saved && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Annulla
              </Button>
            )}
            <a
              href={KEYS_PAGE[provider]}
              target="_blank"
              rel="noreferrer"
              className="ml-auto inline-flex items-center gap-1.5 py-2 text-sm text-muted underline underline-offset-4 hover:text-text"
            >
              Crea una chiave <ExternalLink size={14} />
            </a>
          </div>
        </form>
      )}
      <div className="mt-2 empty:hidden" aria-live="polite">
        <ErrorText id={`${id}-error`}>{error}</ErrorText>
        {note && <p className="text-sm text-muted">{note}</p>}
      </div>
    </section>
  );
}

export function KeysNotice() {
  return (
    <div className="space-y-2 text-[15px] text-muted">
      <p>
        <strong className="font-semibold text-text">Le chiavi API non sono incluse negli abbonamenti.</strong> ChatGPT
        Plus e Claude Pro valgono solo per le rispettive app: le API si pagano a parte, in base all’uso, con un credito
        da caricare sui siti di OpenAI e Anthropic.
      </p>
      <p>
        Council verifica ogni chiave senza consumare credito e la salva cifrata sul proprio server. Nel browser restano
        visibili solo gli ultimi 4 caratteri.
      </p>
    </div>
  );
}
