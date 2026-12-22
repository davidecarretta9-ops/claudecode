'use client';

import { useState } from 'react';
import { COMPANY_NAME, effortsFor, fitEffort, MODELS, MODES, PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import type { Effort, Provider, SessionConfig, User } from '@/lib/types';
import { EffortSelect, Group, Option, Segmented } from './form';
import { Button, Dialog, Mark } from './ui';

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
          onModel={(openaiModel) =>
            set({ openaiModel, openaiEffort: fitEffort(effortsFor('openai', openaiModel), config.openaiEffort) })
          }
          onEffort={(openaiEffort) => set({ openaiEffort })}
        />
        <ProviderColumn
          provider="anthropic"
          model={config.anthropicModel}
          effort={config.anthropicEffort}
          onModel={(anthropicModel) =>
            set({ anthropicModel, anthropicEffort: fitEffort(effortsFor('anthropic', anthropicModel), config.anthropicEffort) })
          }
          onEffort={(anthropicEffort) => set({ anthropicEffort })}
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
  effort: Effort;
  onModel: (id: string) => void;
  onEffort: (e: Effort) => void;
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
      <EffortSelect
        label={`Sforzo di ${PROVIDER_NAME[provider]}`}
        value={effort}
        options={effortsFor(provider, model)}
        onChange={onEffort}
      />
    </div>
  );
}
