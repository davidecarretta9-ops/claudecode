'use client';

import { Check, Copy, ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, errorText } from '@/lib/api';
import { CLAUDE_TASK_PROMPT, CODEX_LOGIN, type CloudKey, type CloudLinks as Links } from '@/lib/cloud';
import { SocialIcon } from './SocialIcon';
import { Button, ErrorText, Mark } from './ui';

// Le impostazioni e la pagina di Code mostrano gli stessi collegamenti: chi li cambia avvisa l'altra.
let known: Links | null = null;
const listeners = new Set<(l: Links) => void>();
function publish(links: Links) {
  known = links;
  listeners.forEach((l) => l(links));
}

/** Cosa è collegato per lavorare nel cloud. Null finché non si sa. */
export function useCloudLinks(active = true) {
  const [links, setLinks] = useState(known);
  const [error, setError] = useState<ApiError | null>(null);
  const refresh = useCallback(
    () =>
      api.cloud().then(
        (r) => {
          setError(null);
          publish(r.links);
        },
        (e) => setError(e instanceof ApiError ? e : new ApiError(0, errorText(e))),
      ),
    [],
  );
  useEffect(() => {
    if (!active) return;
    listeners.add(setLinks);
    void refresh();
    // L'accesso a ChatGPT si fa nel terminale: tornando sulla pagina si vede subito.
    window.addEventListener('focus', refresh);
    return () => {
      listeners.delete(setLinks);
      window.removeEventListener('focus', refresh);
    };
  }, [active, refresh]);
  return { links, error, refresh };
}

const GITHUB_TOKEN =
  'https://github.com/settings/personal-access-tokens/new?name=Council&description=Code%20nel%20cloud&contents=write&pull_requests=write';

/** Collega GitHub e gli abbonamenti Claude e ChatGPT per lavorare nel cloud. */
export function CloudLinks() {
  const { links, error, refresh } = useCloudLinks();
  if (error?.status === 403) return null; // qui la modalità Code non è disponibile
  return (
    <section className="space-y-3">
      <h3 className="text-[17px] font-semibold">Code nel cloud</h3>
      <p className="text-[15px] text-muted">
        Per lavorare su un repository GitHub con i tuoi abbonamenti Claude e ChatGPT, senza chiavi API. Collega GitHub e almeno uno dei
        due.
      </p>
      <ErrorText>{error?.message}</ErrorText>
      {links && (
        <>
          <Paste
            what="github"
            icon={<SocialIcon social="github" />}
            name="GitHub"
            saved={links.github?.last4}
            fields={[{ label: 'Token di GitHub', placeholder: 'github_pat_…', secret: true }]}
          >
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                <Out href={GITHUB_TOKEN}>Crea un token su GitHub</Out>: i permessi sono già scelti (Contents e Pull requests, in scrittura).
              </li>
              <li>In “Repository access” scegli i progetti su cui vuoi lavorare.</li>
              <li>Copia il token e incollalo qui.</li>
            </ol>
          </Paste>

          <Paste
            what="claude-cloud"
            icon={<Mark provider="anthropic" size={22} />}
            name="Claude"
            saved={links.claude?.last4}
            fields={[
              { label: 'Indirizzo dell’attività (Fire URL)', placeholder: 'https://api.anthropic.com/v1/claude_code/routines/trig_…/fire' },
              { label: 'Token dell’attività', placeholder: 'sk-ant-oat…', secret: true },
            ]}
          >
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>
                Apri <Out href="https://claude.ai/code/routines">le attività di Claude</Out> e creane una nuova. Chiamala “Council”.
              </li>
              <li>
                Come istruzioni incolla questo testo: <CopyButton text={CLAUDE_TASK_PROMPT} label="Copia le istruzioni" />
              </li>
              <li>In “Repository” aggiungi i progetti su cui vuoi lavorare. Qui scegli anche il modello.</li>
              <li>In “Trigger” scegli API, poi crea l’attività.</li>
              <li>
                Copia qui sotto l’indirizzo e il token. Il token si vede una volta sola: se non lo trovi, modifica l’attività, apri il trigger API
                e premi “Generate token”.
              </li>
            </ol>
          </Paste>

          <div className="pane rounded-3xl p-5">
            <Head icon={<Mark provider="openai" size={22} />} name="ChatGPT (Codex)" on={links.codex === 'chatgpt'} />
            {links.codex === 'chatgpt' ? (
              <p className="mt-2 text-[15px] text-muted">
                Usa l’accesso fatto su questo computer. Per uscire: <code className="font-mono text-sm">npx codex logout</code>
              </p>
            ) : links.codex === 'missing' ? (
              <p className="mt-2 text-[15px] text-muted">Il programma di Codex non è installato. Esegui npm install nella cartella di Council e riavvia.</p>
            ) : (
              <div className="mt-3 space-y-3 text-[15px] text-muted">
                {links.codex === 'other' && <p>Codex è collegato in un altro modo: per il cloud serve l’accesso con ChatGPT.</p>}
                <ol className="list-decimal space-y-1.5 pl-5">
                  <li>
                    Apri <Out href="https://chatgpt.com/codex">Codex</Out>, collega GitHub e prepara un ambiente per il tuo progetto.
                  </li>
                  <li>
                    Nel terminale, dalla cartella di Council, esegui <CopyButton text={CODEX_LOGIN} label={CODEX_LOGIN} mono /> e accedi con
                    ChatGPT.
                  </li>
                </ol>
                <Button onClick={() => void refresh()}>Ricontrolla</Button>
              </div>
            )}
          </div>
          <p className="text-[15px] text-muted">
            Council salva cifrati il token di GitHub e quello dell’attività di Claude. Non vede mai le password o gli accessi a Claude e
            ChatGPT.
          </p>
        </>
      )}
    </section>
  );
}

function Head({ icon, name, on }: { icon: ReactNode; name: string; on: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      {icon}
      <h4 className="flex-1 font-semibold">{name}</h4>
      {on && (
        <span className="flex items-center gap-1.5 text-[15px]">
          <Check size={17} /> Collegato
        </span>
      )}
    </div>
  );
}

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-text underline underline-offset-4">
    {children} <ExternalLink size={13} />
  </a>
);

function CopyButton({ text, label, mono }: { text: string; label: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title="Copia"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        });
      }}
      className={`press chip inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-text ${mono ? 'font-mono text-sm' : ''}`}
    >
      {done ? 'Copiato' : label} {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

/** Un collegamento che si crea incollando qualcosa da un altro sito. */
function Paste({
  what,
  icon,
  name,
  saved,
  fields,
  children,
}: {
  what: CloudKey;
  icon: ReactNode;
  name: string;
  /** Ultimi 4 caratteri, se è già collegato. */
  saved?: string;
  fields: { label: string; placeholder: string; secret?: boolean }[];
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<string[]>(fields.map(() => ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(fn: () => Promise<{ links: Links }>) {
    setBusy(true);
    setError('');
    try {
      publish((await fn()).links);
      setValues(fields.map(() => ''));
      setEditing(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.linkCloud(what, values.join('\n')));
  };

  return (
    <div className="pane rounded-3xl p-5">
      <Head icon={icon} name={name} on={!!saved} />
      {saved && !editing ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="mr-auto text-[15px] text-muted">
            Termina con <span className="font-mono">{saved}</span>
          </span>
          <Button disabled={busy} onClick={() => setEditing(true)}>
            Sostituisci
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void run(() => api.unlinkCloud(what))}>
            Rimuovi
          </Button>
        </div>
      ) : (
        <form onSubmit={save} className="mt-3 space-y-3">
          <div className="text-[15px] text-muted">{children}</div>
          {fields.map((f, i) => (
            <label key={f.label} className="block space-y-1.5">
              <span className="block text-sm text-muted">{f.label}</span>
              <input
                type={f.secret ? 'password' : 'text'}
                value={values[i]}
                onChange={(e) => setValues(values.map((v, n) => (n === i ? e.target.value : v)))}
                placeholder={f.placeholder}
                autoComplete="off"
                spellCheck={false}
                className="field font-mono text-[15px]"
              />
            </label>
          ))}
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || values.some((v) => !v.trim())}>
              {busy ? 'Verifica in corso…' : 'Collega'}
            </Button>
            {saved && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Annulla
              </Button>
            )}
          </div>
        </form>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
