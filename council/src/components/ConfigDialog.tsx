'use client';

import { Check } from 'lucide-react';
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
        <p className="mb-4 rounded-2xl bg-fill-strong px-4 py-3 text-[15px]">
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
        <div className="space-y-2">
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
      <legend className="mb-2.5 text-[17px] font-semibold tracking-[-0.018em]">{title}</legend>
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
        'press flex gap-3 rounded-[18px] px-3.5 py-2.5 ring-inset has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
        checked ? 'bg-fill-strong ring-[1.5px] ring-white/55' : 'bg-white/4 ring-1 ring-line',
      )}
    >
      <input type="radio" name={name} checked={checked} onChange={onSelect} className="peer sr-only" />
      <span
        className={cx(
          'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ring-inset',
          checked ? 'bg-text' : 'ring-[1.5px] ring-faint',
        )}
      >
        <Check
          size={13}
          strokeWidth={3.2}
          className={cx(
            'text-ink transition-[scale,opacity] duration-400 ease-bounce',
            checked ? 'scale-100 opacity-100' : 'scale-50 opacity-0',
          )}
        />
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
    <div className="relative flex max-w-md rounded-full bg-black/25 p-1 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)]">
      {/* La pillola è una sola e scivola sull'opzione scelta. */}
      <span
        aria-hidden
        className="absolute inset-y-1 left-1 rounded-full bg-white/18 shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_3px_10px_rgb(0_0_0/0.3)] transition-[translate] duration-500 ease-spring"
        style={{
          width: `calc((100% - 0.5rem) / ${options.length})`,
          translate: `${options.findIndex((o) => o.id === value) * 100}%`,
        }}
      />
      {options.map((o) => (
        <label
          key={o.id}
          className={cx(
            'relative flex-1 rounded-full px-3 py-2 text-center text-[15px] font-medium has-focus-visible:outline-2',
            value === o.id ? 'text-text' : 'text-muted hover:text-text',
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
