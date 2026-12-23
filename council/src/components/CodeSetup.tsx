'use client';

import { ChevronLeft, Folder, Info } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorText, type FolderList } from '@/lib/api';
import { CLOUD_ACCESS } from '@/lib/cloud';
import { accessFor, AGENT_HINT, AGENT_MODEL, AGENT_NAME, codeEfforts, folderName, soloConfig, type Access, type CodeConfig } from '@/lib/code';
import { lightEffort, lightModel, fitEffort, MODELS, otherProvider, PROVIDERS } from '@/lib/catalog';
import { canPropose } from '@/lib/plan';
import type { CodeEffort, Provider, User } from '@/lib/types';
import { MissingNotice } from './Access';
import { Group, ModelFields, Option, Segmented } from './form';
import { CloudPlace } from './CloudPlace';
import { Button, cx, Dialog, ErrorText, Logo, Mark } from './ui';

/** Si riparte dall'ultima sessione. Se è la prima lavorano insieme, a meno che manchi la chiave di uno dei due. */
export function suggestCode(user: User, last?: CodeConfig): CodeConfig {
  if (last && MODELS[last.provider].some((m) => m.id === last.model)) {
    // I modelli e gli sforzi più costosi si scelgono ogni volta.
    const lighter = (p: Provider, model: string, effort: CodeEffort) => ({ model: lightModel(p, model), effort: lightEffort(effort, 'medium') });
    return {
      ...last,
      ...lighter(last.provider, last.model, last.effort),
      ...(last.partner && { partner: lighter(otherProvider(last.provider), last.partner.model, last.partner.effort) }),
    };
  }
  const provider = canPropose(user, 'anthropic') || !canPropose(user, 'openai') ? 'anthropic' : 'openai';
  const solo: CodeConfig = { provider, folder: '', model: AGENT_MODEL[provider], effort: 'medium', access: 'edit' };
  return PROVIDERS.every((p) => canPropose(user, p)) ? { ...solo, partner: newPartner(provider) } : solo;
}

const newPartner = (lead: Provider): NonNullable<CodeConfig['partner']> => ({
  model: AGENT_MODEL[otherProvider(lead)],
  effort: 'medium',
});

const crewOf = (c: CodeConfig) => (c.partner ? 'both' : c.provider);
const CREW = [
  { id: 'both', name: 'Insieme', hint: 'Si dividono sempre il lavoro' },
  { id: 'anthropic', name: 'Solo Claude Agent', hint: AGENT_HINT.anthropic },
  { id: 'openai', name: 'Solo Codex', hint: AGENT_HINT.openai },
] as const;

/** Chi lavora, dove e con quali permessi. Agente e cartella si scelgono solo all'inizio. */
export function CodeSetup({
  value: c,
  onChange,
  recent = [],
  envs = {},
  user,
  fixed,
  onSettings,
}: {
  value: CodeConfig;
  onChange: (c: CodeConfig) => void;
  recent?: string[];
  /** Ambienti di Codex già usati nel cloud, per repository. */
  envs?: Record<string, string>;
  user: User;
  /** Sessione già iniziata. */
  fixed?: boolean;
  onSettings: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const set = (patch: Partial<CodeConfig>) => onChange({ ...c, ...patch });

  function setPlace(cloud: boolean) {
    if (cloud === !!c.cloud) return;
    // Nel cloud coordina sempre Claude: è l'unico che pubblica di sicuro il lavoro su GitHub.
    const lead = cloud && c.partner && c.provider === 'openai' ? { ...c.partner, provider: 'anthropic' as const, partner: { model: c.model, effort: c.effort } } : {};
    set({ ...lead, folder: '', cloud: cloud ? { base: '' } : undefined, access: cloud && c.access !== 'read' ? 'edit' : c.access });
  }

  /** Codex non può chiedere il permesso: quando coordina lui si passa al livello più prudente che ha. */
  const allowed = (p: Provider): Access => (accessFor(p).some((a) => a.id === c.access) ? c.access : 'read');

  /** Modello e sforzo di uno dei due. Ogni modello ha i suoi livelli di sforzo. */
  function tune(p: Provider, patch: { model?: string; effort?: CodeEffort }) {
    const { model, effort } = { ...soloConfig(c, p), ...patch };
    const next = { model, effort: fitEffort(codeEfforts(p, model), effort) };
    set(p === c.provider ? next : { partner: next });
  }

  function setCrew(crew: (typeof CREW)[number]['id']) {
    if (crew === crewOf(c)) return;
    if (crew === 'both') {
      const lead = c.cloud ? 'anthropic' : c.provider;
      return set({ ...(lead !== c.provider && { provider: lead, model: AGENT_MODEL[lead] }), partner: newPartner(lead) });
    }
    const { model, effort } = c.partner || crew === c.provider ? soloConfig(c, crew) : { model: AGENT_MODEL[crew], effort: c.effort };
    set({ provider: crew, model, effort: fitEffort(codeEfforts(crew, model), effort), access: allowed(crew), partner: undefined });
  }

  /** Chi coordinava diventa l'altro, e viceversa. */
  function setLead(lead: Provider) {
    if (lead === c.provider || !c.partner) return;
    set({ ...c.partner, provider: lead, access: allowed(lead), partner: { model: c.model, effort: c.effort } });
  }

  const team: Provider[] = c.partner ? ['openai', 'anthropic'] : [c.provider];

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
            {/* Per il cloud c'è un riquadro a parte: servono altri collegamenti. */}
            {!c.cloud && <MissingNotice user={user} team={team} className="mt-3" />}
          </fieldset>

          <Group title="Dove si lavora">
            <Segmented
              value={c.cloud ? 'cloud' : 'computer'}
              onChange={(p) => setPlace(p === 'cloud')}
              options={[
                { id: 'computer', label: 'Sul computer' },
                { id: 'cloud', label: 'Nel cloud' },
              ]}
            />
            <p className="mt-2.5 text-[15px] text-muted">
              {c.cloud
                ? 'Su un repository GitHub, con i tuoi abbonamenti Claude e ChatGPT. Il computer deve restare acceso, con Council avviato.'
                : `Su una cartella del computer${user.demo ? '' : user.source === 'plan' ? ', con i tuoi abbonamenti' : ', con le chiavi API'}.`}
            </p>
          </Group>

          {c.cloud ? (
            <CloudPlace value={c} onChange={set} team={team} user={user} envs={envs} onSettings={onSettings} />
          ) : (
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
                {c.folder && <span className="text-sm">Cambia</span>}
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
          )}
        </>
      )}

      {c.partner && !c.cloud && (
        <Group title="Chi coordina">
          <Segmented
            value={c.provider}
            onChange={(p) => setLead(p as Provider)}
            options={(['openai', 'anthropic'] as const).map((p) => ({ id: p, label: AGENT_NAME[p] }))}
          />
          <p className="mt-2.5 text-[15px] text-muted">
            {AGENT_NAME[c.provider]} prepara il lavoro e propone come dividerlo, poi lavorano nello stesso momento.
            Alla fine {AGENT_NAME[otherProvider(c.provider)]} prova il risultato. Chi oggi ha usato meno token prende la parte più grande.
          </p>
        </Group>
      )}

      <Group title={c.partner ? 'Cosa possono fare' : 'Cosa può fare'}>
        <div className={cx('grid gap-2', !fixed && (c.provider === 'openai' && !c.cloud ? 'lg:grid-cols-3' : 'lg:grid-cols-2'))}>
          {(c.cloud ? CLOUD_ACCESS : []).map((a) => (
            <Option key={a.id} name="access" checked={c.access === a.id} onSelect={() => set({ access: a.id })} title={a.label} hint={a.hint} />
          ))}
          {(c.cloud ? [] : accessFor(c.provider)).map((a) => (
            <Option
              key={a.id}
              name="access"
              checked={c.access === a.id}
              onSelect={() => set({ access: a.id as Access })}
              title={a.label}
              hint={c.partner ? a.together : a.hint[c.provider]}
            />
          ))}
        </div>
      </Group>

      {c.cloud && (
        <p className="text-[15px] text-muted">
          {c.partner && 'Si dividono i compiti e lavorano nello stesso momento. '}
          Nel cloud modello e sforzo si scelgono altrove: per Claude nella sua attività su claude.ai, per Codex su chatgpt.com/codex.
        </p>
      )}

      {(c.cloud ? [] : team).map((p) => {
        const { model, effort } = soloConfig(c, p);
        const fields = (
          <ModelFields
            provider={p}
            model={model}
            effort={effort}
            efforts={codeEfforts(p, model)}
            onChange={(patch) => tune(p, patch)}
            stacked={fixed}
            prices={user.source !== 'plan'}
          />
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
  envs,
  user,
  blocked,
  onSettings,
}: {
  config: CodeConfig;
  onChange: (c: CodeConfig) => void;
  recent: string[];
  envs: Record<string, string>;
  user: User;
  blocked: string | null;
  onSettings: () => void;
}) {
  return (
    <div data-slide className="mx-auto max-w-3xl px-5 pt-24 pb-[calc(var(--dock)+1.5rem)]">
      <Logo size={44} animate />
      <h1 className="mt-5 text-[2rem] leading-[1.1] font-semibold tracking-[-0.032em] text-balance sm:text-[2.5rem]">
        Su cosa lavoriamo?
      </h1>
      <p className="mt-3 max-w-prose text-lg leading-relaxed text-muted">
        Scegli chi lavora e su cosa: una cartella del computer o un progetto su GitHub. Poi scrivi cosa vuoi. Gli agenti leggono i file, li modificano e provano il risultato.
      </p>
      {blocked ? (
        <p className="pane mt-8 flex gap-3 rounded-[24px] px-5 py-4">
          <Info size={20} className="mt-0.5 shrink-0 text-muted" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{blocked}</span>
        </p>
      ) : (
        <div className="mt-8">
          <CodeSetup value={config} onChange={onChange} recent={recent} envs={envs} user={user} onSettings={onSettings} />
        </div>
      )}
    </div>
  );
}

