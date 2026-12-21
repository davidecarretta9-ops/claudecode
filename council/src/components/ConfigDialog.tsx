'use client';

import { useId, useState, type ReactNode } from 'react';
import { COMPANY_NAME, EFFORTS, MODELS, MODES, PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import type { Provider, SessionConfig, User } from '@/lib/types';
import { Button, cx, Dialog, Mark } from './ui';

/** Scelta di modelli, sforzo e modalità. Obbligatoria prima di ogni nuova sessione. */
export function ConfigDialog({
  initial,
  editing,
  user,
  onConfirm,
  onClose,
}: {
  initial: SessionConfig;
  /** Vero se si modifica una sessione già avviata. */
  editing: boolean;
  user: User;
  onConfirm: (c: SessionConfig) => void;
  onClose: () => void;
}) {
  const [config, setConfig] = useState(initial);
  const set = (patch: Partial<SessionConfig>) => setConfig((c) => ({ ...c, ...patch }));
  const missing = user.demo ? [] : PROVIDERS.filter((p) => !user.keys[p]);

  return (
    <Dialog
      title={editing ? 'Modifica la configurazione' : 'Configura la nuova sessione'}
      width="max-w-3xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="primary" onClick={() => onConfirm(config)}>
            {editing ? 'Salva modifiche' : 'Avvia sessione'}
          </Button>
        </>
      }
    >
      {editing && <p className="mb-4 text-muted">Le modifiche valgono dalla prossima domanda.</p>}
      {missing.length > 0 && (
        <p className="mb-4 rounded-lg border border-line bg-raised px-3 py-2 text-[15px]">
          Manca la chiave API di {missing.map((p) => COMPANY_NAME[p]).join(' e ')}: aggiungila dalle impostazioni prima
          di inviare una domanda.
        </p>
      )}

      <div className="grid gap-x-8 gap-y-7 md:grid-cols-2">
        <ProviderColumn
          provider="openai"
          model={config.openaiModel}
          effort={config.openaiEffort}
          onModel={(openaiModel) => set({ openaiModel })}
          onEffort={(e) => set({ openaiEffort: e as SessionConfig['openaiEffort'] })}
        />
        <ProviderColumn
          provider="anthropic"
          model={config.anthropicModel}
          effort={config.anthropicEffort}
          onModel={(anthropicModel) => set({ anthropicModel })}
          onEffort={(e) => set({ anthropicEffort: e as SessionConfig['anthropicEffort'] })}
        />
      </div>
      <p className="mt-3 text-sm text-faint">
        Prezzi indicativi per milione di token, in ingresso e in uscita. Uno sforzo più alto migliora il ragionamento ma
        aumenta tempi e costi.
      </p>

      <Group title="Come collaborano" className="mt-7">
        <div className="grid gap-2 md:grid-cols-2">
          {MODES.map((m) => (
            <Option
              key={m.id}
              name="mode"
              checked={config.mode === m.id}
              onSelect={() => set({ mode: m.id })}
              title={m.label}
              hint={m.hint}
            />
          ))}
        </div>
      </Group>

      <Group title="Chi scrive la risposta finale" className="mt-7">
        <Segmented
          value={config.writer}
          onChange={(w) => set({ writer: w as SessionConfig['writer'] })}
          options={[
            { id: 'auto', label: 'Automatico' },
            { id: 'openai', label: PROVIDER_NAME.openai },
            { id: 'anthropic', label: PROVIDER_NAME.anthropic },
          ]}
        />
        {config.writer === 'auto' && (
          <p className="mt-2 text-sm text-muted">
            Claude per programmazione e scrittura, ChatGPT per calcoli, dati e strategia.
          </p>
        )}
      </Group>
    </Dialog>
  );
}

function ProviderColumn({
  provider,
  model,
  effort,
  onModel,
  onEffort,
}: {
  provider: Provider;
  model: string;
  effort: string;
  onModel: (id: string) => void;
  onEffort: (id: string) => void;
}) {
  return (
    <div className="space-y-4">
      <Group
        title={
          <span className="flex items-center gap-2">
            <Mark provider={provider} size={18} /> Modello {PROVIDER_NAME[provider]}
          </span>
        }
      >
        <div className="space-y-1.5">
          {MODELS[provider].map((m) => (
            <Option
              key={m.id}
              name={`model-${provider}`}
              checked={model === m.id}
              onSelect={() => onModel(m.id)}
              title={m.name}
              hint={m.hint}
              side={`${m.price.input.toLocaleString('it-IT')} / ${m.price.output.toLocaleString('it-IT')} $`}
            />
          ))}
        </div>
      </Group>
      <Group title={`Sforzo di ${PROVIDER_NAME[provider]}`}>
        <Segmented value={effort} onChange={onEffort} options={EFFORTS} />
      </Group>
    </div>
  );
}

function Group({ title, className, children }: { title: ReactNode; className?: string; children: ReactNode }) {
  return (
    <fieldset className={className}>
      <legend className="mb-2 font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

function Option({
  name,
  checked,
  onSelect,
  title,
  hint,
  side,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  hint: string;
  side?: string;
}) {
  return (
    <label
      className={cx(
        'relative flex gap-3 rounded-lg border px-3 py-2 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
        checked ? 'border-faint bg-raised' : 'border-line hover:bg-raised',
      )}
    >
      <input type="radio" name={name} checked={checked} onChange={onSelect} className="peer sr-only" />
      <span
        className={cx(
          'mt-1 grid size-4 shrink-0 place-items-center rounded-full border',
          checked ? 'border-text' : 'border-faint',
        )}
      >
        {checked && <span className="size-2 rounded-full bg-text" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex justify-between gap-3">
          <span className="font-medium">{title}</span>
          {side && <span className="text-sm whitespace-nowrap text-faint tabular-nums">{side}</span>}
        </span>
        <span className="block text-sm text-muted">{hint}</span>
      </span>
    </label>
  );
}

function Segmented({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (id: string) => void;
  options: { id: string; label: string }[];
}) {
  const name = useId();
  return (
    <div className="flex max-w-md rounded-lg border border-line p-1">
      {options.map((o) => (
        <label
          key={o.id}
          className={cx(
            'relative flex-1 rounded-md px-3 py-1.5 text-center text-[15px] transition-colors has-focus-visible:outline-2',
            value === o.id ? 'bg-hover font-medium' : 'text-muted hover:text-text',
          )}
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={value === o.id}
            onChange={() => onChange(o.id)}
          />
          {o.label}
        </label>
      ))}
    </div>
  );
}
