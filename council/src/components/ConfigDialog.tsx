'use client';

import { useState } from 'react';
import { chatTeam, consumption, effortsFor, fitEffort, HAND, MODELS, MODES, PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import type { Effort, Provider, SessionConfig, User } from '@/lib/types';
import { MissingNotice } from './Access';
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
  const plan = user.source === 'plan';
  const team = chatTeam(config);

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
      <Group title="Come rispondono" className="mb-5">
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

      {config.mode !== 'split' && (
        <Group title={config.mode === 'direct' ? 'Chi risponde' : 'Chi scrive la risposta finale'} className="mb-5">
          <Segmented
            value={config.writer === 'auto' ? HAND : config.writer}
            onChange={(w) => set({ writer: w as Provider })}
            options={PROVIDERS.map((p) => ({ id: p, label: PROVIDER_NAME[p] }))}
          />
        </Group>
      )}
      <MissingNotice team={team} user={user} className="mb-4" />

      <div className={team.length === 2 ? 'grid gap-x-8 gap-y-7 md:grid-cols-2' : ''}>
        {team.includes('openai') && <ProviderColumn
          provider="openai"
          prices={!plan}
          model={config.openaiModel}
          effort={config.openaiEffort}
          onModel={(openaiModel) =>
            set({ openaiModel, openaiEffort: fitEffort(effortsFor('openai', openaiModel), config.openaiEffort) })
          }
          onEffort={(openaiEffort) => set({ openaiEffort })}
        />}
        {team.includes('anthropic') && <ProviderColumn
          provider="anthropic"
          prices={!plan}
          model={config.anthropicModel}
          effort={config.anthropicEffort}
          onModel={(anthropicModel) =>
            set({ anthropicModel, anthropicEffort: fitEffort(effortsFor('anthropic', anthropicModel), config.anthropicEffort) })
          }
          onEffort={(anthropicEffort) => set({ anthropicEffort })}
        />}
      </div>
      <p className="mt-3 text-sm text-faint">
        {plan
          ? 'I modelli più potenti e gli sforzi più alti ragionano meglio, ma sono più lenti e consumano prima il limite dei tuoi abbonamenti.'
          : 'Prezzi indicativi per milione di token, in ingresso e in uscita. Uno sforzo più alto migliora il ragionamento ma aumenta tempi e costi.'}
      </p>

      <Group title="Cronologia della chat" className="mt-6">
        <Segmented
          value={config.context ?? 'balanced'}
          onChange={(value) => set({ context: value === 'extended' ? 'extended' : 'balanced' })}
          options={[{ id: 'balanced', label: 'Bilanciata' }, { id: 'extended', label: 'Estesa' }]}
        />
        <p className="mt-2 text-sm text-muted">
          {config.context === 'extended'
            ? 'Fino a 400.000 caratteri dei messaggi precedenti. Utile per rileggere lavori lunghi. Consuma più token.'
            : 'Fino a 48.000 caratteri dei messaggi precedenti, con priorità alle ultime risposte e alla richiesta iniziale.'}
          {' '}La domanda attuale e la lunghezza della risposta restano invariate.
        </p>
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
  prices,
}: {
  provider: Provider;
  model: string;
  effort: Effort;
  onModel: (id: string) => void;
  onEffort: (e: Effort) => void;
  prices: boolean;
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
              hint={prices ? m.hint : `${m.hint}, ${consumption(m, provider)}`}
              side={prices ? `${m.price.input.toLocaleString('it-IT')} / ${m.price.output.toLocaleString('it-IT')} $` : undefined}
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
