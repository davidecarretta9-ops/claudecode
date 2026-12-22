'use client';

import { ChevronLeft, Folder, Info } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorText, type FolderList } from '@/lib/api';
import { accessFor, AGENT_HINT, AGENT_MODEL, AGENT_NAME, codeEfforts, folderName, type Access, type CodeConfig } from '@/lib/code';
import { COMPANY_NAME, fitEffort, MODELS } from '@/lib/catalog';
import type { Provider, User } from '@/lib/types';
import { EffortSelect, Group, Option } from './form';
import { Button, cx, Dialog, ErrorText, Logo, Mark } from './ui';

/** Si riparte dall'ultima sessione; se è la prima, dall'agente di cui c'è già la chiave. */
export function suggestCode(user: User, last?: CodeConfig): CodeConfig {
  if (last && MODELS[last.provider].some((m) => m.id === last.model)) return last;
  const provider = user.keys.anthropic || !user.keys.openai ? 'anthropic' : 'openai';
  return { provider, folder: '', model: AGENT_MODEL[provider], effort: 'medium', access: 'edit' };
}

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

  /** Ogni modello ha i suoi livelli di sforzo. */
  function setModel(model: string, patch: Partial<CodeConfig> = {}) {
    const efforts = codeEfforts(patch.provider ?? c.provider, model);
    set({ ...patch, model, effort: fitEffort(efforts, c.effort) });
  }

  function setProvider(provider: Provider) {
    if (provider === c.provider) return;
    // Codex non può chiedere il permesso: si passa al livello più prudente che ha.
    const access = accessFor(provider).some((a) => a.id === c.access) ? c.access : 'read';
    setModel(AGENT_MODEL[provider], { provider, access });
  }

  return (
    <div className="space-y-7">
      {!fixed && (
        <>
          <fieldset>
            <legend className="sr-only">Agente</legend>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {(['anthropic', 'openai'] as const).map((p) => (
                <label
                  key={p}
                  className={cx(
                    'press flex items-center gap-3.5 rounded-[22px] px-4 py-3.5 ring-inset has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
                    c.provider === p ? 'bg-fill-strong ring-[1.5px] ring-white/55' : 'bg-white/4 ring-1 ring-line',
                  )}
                >
                  <input
                    type="radio"
                    name="agent"
                    className="sr-only"
                    checked={c.provider === p}
                    onChange={() => setProvider(p)}
                  />
                  <Mark provider={p} size={30} />
                  <span className="min-w-0">
                    <span className="block text-[17px] font-semibold">{AGENT_NAME[p]}</span>
                    <span className={cx('block text-sm', c.provider !== p && 'text-muted')}>{AGENT_HINT[p]}</span>
                  </span>
                </label>
              ))}
            </div>
            {!user.demo && !user.keys[c.provider] && (
              <p className="mt-3 rounded-2xl bg-fill-strong px-4 py-3 text-[15px]">
                Manca la chiave API di {COMPANY_NAME[c.provider]}: aggiungila dalle impostazioni.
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

      <Group title="Cosa può fare">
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

      <div className={cx('grid gap-3', !fixed && 'sm:grid-cols-2')}>
        <label className="block space-y-1.5">
          <span className="block text-sm text-muted">Modello (prezzo di entrata / uscita)</span>
          <select value={c.model} onChange={(e) => setModel(e.target.value)} className="field">
            {MODELS[c.provider].map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.price.input.toLocaleString('it-IT')} / {m.price.output.toLocaleString('it-IT')} $)
              </option>
            ))}
          </select>
        </label>
        <EffortSelect
          label="Sforzo"
          value={c.effort}
          options={codeEfforts(c.provider, c.model)}
          onChange={(effort) => set({ effort })}
        />
      </div>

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

/** Pagina iniziale della modalità Codice. */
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
        Scegli un agente e una cartella del computer, poi scrivi cosa vuoi. Legge i file, li modifica e prova il risultato.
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

