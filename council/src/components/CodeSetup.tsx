'use client';

import { ChevronLeft, Folder, Info } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorText, type FolderList } from '@/lib/api';
import { accessFor, AGENT_HINT, AGENT_MODEL, AGENT_NAME, codeEfforts, folderName, otherAgent, soloConfig, type Access, type CodeConfig } from '@/lib/code';
import { COMPANY_NAME, fitEffort, MODELS } from '@/lib/catalog';
import type { CodeEffort, Provider, User } from '@/lib/types';
import { EffortSelect, Group, Option, Segmented } from './form';
import { Button, cx, Dialog, ErrorText, Logo, Mark } from './ui';

/** Si riparte dall'ultima sessione. Se è la prima lavorano insieme, a meno che manchi la chiave di uno dei due. */
export function suggestCode(user: User, last?: CodeConfig): CodeConfig {
  if (last && MODELS[last.provider].some((m) => m.id === last.model)) return last;
  const provider = user.keys.anthropic || !user.keys.openai ? 'anthropic' : 'openai';
  const solo: CodeConfig = { provider, folder: '', model: AGENT_MODEL[provider], effort: 'medium', access: 'edit' };
  return user.demo || (user.keys.anthropic && user.keys.openai) ? { ...solo, partner: newPartner(provider) } : solo;
}

const newPartner = (writer: Provider): NonNullable<CodeConfig['partner']> => ({
  model: AGENT_MODEL[otherAgent(writer)],
  effort: 'medium',
});

const crewOf = (c: CodeConfig) => (c.partner ? 'both' : c.provider);
const CREW = [
  { id: 'both', name: 'Insieme', hint: 'Uno scrive, l’altro controlla' },
  { id: 'anthropic', name: 'Solo Claude Agent', hint: AGENT_HINT.anthropic },
  { id: 'openai', name: 'Solo Codex', hint: AGENT_HINT.openai },
] as const;

/** Chi lavora, dove e con quali permessi. Agente e cartella si scelgono solo all'inizio. */
export function CodeSetup({
  value: c,
  onChange,
  recent = [],
  user,
  fixed,
}: {
  value: CodeConfig;
  onChange: (c: CodeConfig) => void;
  recent?: string[];
  user: User;
  /** Sessione già iniziata. */
  fixed?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const set = (patch: Partial<CodeConfig>) => onChange({ ...c, ...patch });

  /** Codex non può chiedere il permesso: quando scrive lui si passa al livello più prudente che ha. */
  const allowed = (p: Provider): Access => (accessFor(p).some((a) => a.id === c.access) ? c.access : 'read');

  /** Modello e sforzo di uno dei due. Ogni modello ha i suoi livelli di sforzo. */
  function tune(p: Provider, patch: { model?: string; effort?: CodeEffort }) {
    const { model, effort } = { ...soloConfig(c, p), ...patch };
    const next = { model, effort: fitEffort(codeEfforts(p, model), effort) };
    set(p === c.provider ? next : { partner: next });
  }

  function setCrew(crew: (typeof CREW)[number]['id']) {
    if (crew === crewOf(c)) return;
    if (crew === 'both') return set({ partner: newPartner(c.provider) });
    const { model, effort } = c.partner || crew === c.provider ? soloConfig(c, crew) : { model: AGENT_MODEL[crew], effort: c.effort };
    set({ provider: crew, model, effort: fitEffort(codeEfforts(crew, model), effort), access: allowed(crew), partner: undefined });
  }

  /** Chi scriveva passa al controllo, e viceversa. */
  function setWriter(writer: Provider) {
    if (writer === c.provider || !c.partner) return;
    set({ ...c.partner, provider: writer, access: allowed(writer), partner: { model: c.model, effort: c.effort } });
  }

  const team: Provider[] = c.partner ? ['openai', 'anthropic'] : [c.provider];
  const missing = user.demo ? [] : team.filter((p) => !user.keys[p]);

  return (
    <div className="space-y-7">
      {!fixed && (
        <>
          <fieldset>
            <legend className="sr-only">Chi lavora</legend>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {CREW.map(({ id, name, hint }) => {
                const on = crewOf(c) === id;
                return (
                  <label
                    key={id}
                    className={cx(
                      'press flex items-center gap-3.5 rounded-[22px] px-4 py-3.5 ring-inset has-focus-visible:outline-2 has-focus-visible:outline-offset-2 sm:flex-col sm:items-start sm:gap-2.5',
                      on ? 'bg-fill-strong ring-[1.5px] ring-white/55' : 'bg-white/4 ring-1 ring-line',
                    )}
                  >
                    <input type="radio" name="agent" className="sr-only" checked={on} onChange={() => setCrew(id)} />
                    <span className="grid w-7 shrink-0 place-items-center sm:place-items-start">
                      {id === 'both' ? <Logo size={28} /> : <Mark provider={id} size={28} />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[17px] font-semibold">{name}</span>
                      <span className={cx('block text-sm', !on && 'text-muted')}>{hint}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            {missing.length > 0 && (
              <p className="mt-3 rounded-2xl bg-fill-strong px-4 py-3 text-[15px]">
                {missing.length > 1
                  ? 'Mancano le chiavi API di OpenAI e Anthropic: aggiungile dalle impostazioni.'
                  : `Manca la chiave API di ${COMPANY_NAME[missing[0]]}: aggiungila dalle impostazioni.`}
              </p>
            )}
          </fieldset>

          <Group title="Cartella">
            <button
              type="button"
              onClick={() => setPicking(true)}
              className="press chip flex min-h-13 w-full items-center gap-3 rounded-[18px] px-4 py-2 text-left"
            >
              <Folder size={18} className="shrink-0 text-muted" />
              {c.folder ? (
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{folderName(c.folder)}</span>
                  <span className="block truncate text-sm text-muted">{c.folder}</span>
                </span>
              ) : (
                <span className="flex-1">Scegli una cartella</span>
              )}
              {c.folder && <span className="text-sm text-muted">Cambia</span>}
            </button>
            {recent.filter((f) => f !== c.folder).length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {recent
                  .filter((f) => f !== c.folder)
                  .slice(0, 4)
                  .map((f) => (
                    <button
                      key={f}
                      type="button"
                      title={f}
                      onClick={() => set({ folder: f })}
                      className="press chip max-w-56 truncate rounded-full px-4 py-1.5 text-[15px]"
                    >
                      {folderName(f)}
                    </button>
                  ))}
              </div>
            )}
          </Group>
        </>
      )}

      {c.partner && (
        <Group title="Chi scrive il codice">
          <Segmented
            value={c.provider}
            onChange={(p) => setWriter(p as Provider)}
            options={(['openai', 'anthropic'] as const).map((p) => ({ id: p, label: AGENT_NAME[p] }))}
          />
          <p className="mt-2.5 text-[15px] text-muted">
            Prima ognuno prepara un piano. Poi {AGENT_NAME[c.provider]} fa il lavoro e {AGENT_NAME[otherAgent(c.provider)]} lo
            controlla: se trova problemi, glieli fa correggere. Costa di più e richiede più tempo di un agente solo.
          </p>
        </Group>
      )}

      <Group title={c.partner ? `Cosa può fare ${AGENT_NAME[c.provider]}` : 'Cosa può fare'}>
        <div className={cx('grid gap-2', !fixed && (c.provider === 'anthropic' ? 'lg:grid-cols-3' : 'lg:grid-cols-2'))}>
          {accessFor(c.provider).map((a) => (
            <Option
              key={a.id}
              name="access"
              checked={c.access === a.id}
              onSelect={() => set({ access: a.id as Access })}
              title={a.label}
              hint={a.hint[c.provider]}
            />
          ))}
        </div>
      </Group>

      {team.map((p) => {
        const { model, effort } = soloConfig(c, p);
        const fields = (
          <div className={cx('grid gap-3', !fixed && 'sm:grid-cols-2')}>
            <label className="block space-y-1.5">
              <span className="block text-sm text-muted">Modello (prezzo di entrata / uscita)</span>
              <select value={model} onChange={(e) => tune(p, { model: e.target.value })} className="field">
                {MODELS[p].map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.price.input.toLocaleString('it-IT')} / {m.price.output.toLocaleString('it-IT')} $)
                  </option>
                ))}
              </select>
            </label>
            <EffortSelect label="Sforzo" value={effort} options={codeEfforts(p, model)} onChange={(e) => tune(p, { effort: e })} />
          </div>
        );
        return c.partner ? (
          <Group
            key={p}
            title={
              <span className="flex items-center gap-2.5">
                <Mark provider={p} size={16} /> {AGENT_NAME[p]}
              </span>
            }
          >
            {fields}
          </Group>
        ) : (
          <div key={p}>{fields}</div>
        );
      })}

      {picking && (
        <FolderDialog
          start={c.folder}
          onPick={(folder) => {
            set({ folder });
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}

function FolderDialog({
  start,
  onPick,
  onClose,
}: {
  start: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [here, setHere] = useState<FolderList | null>(null);
  const [error, setError] = useState('');

  async function open(path?: string) {
    setError('');
    try {
      setHere(await api.folders(path));
    } catch (e) {
      setError(errorText(e));
    }
  }
  useEffect(() => {
    // La cartella di prima potrebbe non esserci più: in quel caso si riparte dall'inizio.
    api.folders(start || undefined).then(setHere, () => void open());
  }, [start]);

  const join = (name: string) => `${here!.path.replace(/[\\/]$/, '')}/${name}`;
  return (
    <Dialog
      title="Scegli la cartella"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="primary" disabled={!here?.usable} onClick={() => onPick(here!.path)}>
            {here?.usable ? `Usa “${folderName(here.path).slice(0, 24)}”` : 'Usa questa cartella'}
          </Button>
        </>
      }
    >
      <p className="mb-3 truncate text-[15px] text-muted" title={here?.path}>
        {here?.path ?? 'Caricamento…'}
      </p>
      <ErrorText>{error}</ErrorText>
      {here && (
        <>
          <ul className="h-[min(22rem,45dvh)] overflow-y-auto rounded-[20px] bg-black/25 p-1.5">
            {here.parent && (
              <li>
                <button
                  type="button"
                  onClick={() => open(here.parent!)}
                  className="press flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left text-muted"
                >
                  <ChevronLeft size={18} /> Indietro
                </button>
              </li>
            )}
            {here.folders.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  onClick={() => open(join(name))}
                  className="press flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left"
                >
                  <Folder size={18} className="shrink-0 text-muted" />
                  <span className="truncate">{name}</span>
                </button>
              </li>
            ))}
            {!here.folders.length && <li className="px-3 py-2.5 text-[15px] text-muted">Nessuna sottocartella.</li>}
          </ul>
          {here.usable && !here.git && (
            <p className="mt-3 flex gap-2.5 text-[15px] text-muted">
              <Info size={17} className="mt-0.5 shrink-0" />
              Questa cartella non usa Git: le modifiche non si potranno annullare. Fanne prima una copia.
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}

/** Pagina iniziale della modalità Code. */
export function CodeHome({
  config,
  onChange,
  recent,
  user,
  blocked,
}: {
  config: CodeConfig;
  onChange: (c: CodeConfig) => void;
  recent: string[];
  user: User;
  blocked: string | null;
}) {
  return (
    <div data-slide className="mx-auto max-w-3xl px-5 pt-24 pb-[calc(var(--dock)+1.5rem)]">
      <Logo size={44} animate />
      <h1 className="mt-5 text-[2rem] leading-[1.1] font-semibold tracking-[-0.032em] text-balance sm:text-[2.5rem]">
        Su cosa lavoriamo?
      </h1>
      <p className="mt-3 max-w-prose text-lg leading-relaxed text-muted">
        Scegli chi lavora e una cartella del computer, poi scrivi cosa vuoi. Gli agenti leggono i file, li modificano e provano il risultato.
      </p>
      {blocked ? (
        <p className="pane mt-8 flex gap-3 rounded-[24px] px-5 py-4">
          <Info size={20} className="mt-0.5 shrink-0 text-muted" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{blocked}</span>
        </p>
      ) : (
        <div className="mt-8">
          <CodeSetup value={config} onChange={onChange} recent={recent} user={user} />
        </div>
      )}
    </div>
  );
}

