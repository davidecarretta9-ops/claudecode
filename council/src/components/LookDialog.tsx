'use client';

import { DEFAULT_LOOK, tooClose, type Glow, type Look } from '@/lib/look';
import { Group, Segmented } from './form';
import { ColorPicker, ScenePicker } from './look-fields';
import type { Area } from './Sidebar';
import { Button, Dialog, ErrorText, Mark, Switch } from './ui';

const same = (a: Look, b: Look) => (Object.keys(a) as (keyof Look)[]).every((k) => a[k] === b[k]);

/** Ambienti e colori. Ogni scelta si vede e si salva subito. */
export function LookDialog({
  look,
  area,
  error,
  onArea,
  onChange,
  onClose,
}: {
  look: Look;
  /** Di quale modalità si sta scegliendo l'ambiente: è quello mostrato dietro la finestra. */
  area: Area;
  error: string;
  onArea: (a: Area) => void;
  onChange: (look: Look) => void;
  onClose: () => void;
}) {
  const set = (patch: Partial<Look>) => onChange({ ...look, ...patch });
  /** Se il colore è già dell'altro, se li scambiano. */
  function setColor(who: 'gpt' | 'claude', hex: string) {
    const other = who === 'gpt' ? 'claude' : 'gpt';
    set({ [who]: hex, ...(look[other] === hex && { [other]: look[who] }) });
  }

  return (
    <Dialog
      title="Aspetto"
      width="max-w-xl"
      clear
      onClose={onClose}
      footer={
        <>
          <div className="mr-auto flex min-w-0 flex-1 items-center">
            <ErrorText>{error}</ErrorText>
          </div>
          <Button variant="ghost" disabled={same(look, DEFAULT_LOOK)} onClick={() => onChange(DEFAULT_LOOK)}>
            Ripristina
          </Button>
          <Button variant="primary" onClick={onClose}>
            Fatto
          </Button>
        </>
      }
    >
      <div className="space-y-7">
        <Group title="Ambiente">
          <div className="mb-3.5">
            <Segmented
              value={area}
              onChange={(a) => onArea(a as Area)}
              options={[
                { id: 'chat', label: 'Chat' },
                { id: 'code', label: 'Code' },
              ]}
            />
          </div>
          {area === 'code' ? (
            <ScenePicker
              key="code"
              look={look}
              value={look.codeScene}
              onChange={(codeScene) => set({ codeScene })}
              same={{ label: 'Come in Chat', scene: look.scene }}
            />
          ) : (
            <ScenePicker key="chat" look={look} value={look.scene} onChange={(scene) => scene && set({ scene })} />
          )}
          <p className="mt-2 text-sm text-muted">
            {area === 'chat'
              ? '“Due luci” usa i colori di ChatGPT e Claude. Ogni bot può avere il suo ambiente, da “Modifica bot”.'
              : 'Così capisci subito se sei in Chat o in Code.'}
          </p>
        </Group>

        {(['gpt', 'claude'] as const).map((who) => (
          <Group
            key={who}
            title={
              <span className="flex items-center gap-2.5">
                <Mark provider={who === 'gpt' ? 'openai' : 'anthropic'} size={16} />
                {who === 'gpt' ? 'Colore di ChatGPT' : 'Colore di Claude'}
              </span>
            }
          >
            <ColorPicker
              label={who === 'gpt' ? 'Colore di ChatGPT' : 'Colore di Claude'}
              value={look[who]}
              onChange={(hex) => hex && setColor(who, hex)}
            />
          </Group>
        ))}
        {tooClose(look.gpt, look.claude) && (
          <p role="status" className="rounded-2xl bg-fill-strong px-4 py-3 text-[15px]">
            I due colori si somigliano: sarà più difficile capire chi parla.
          </p>
        )}

        <Group title="Luci dello sfondo">
          <Segmented
            value={look.glow}
            onChange={(g) => set({ glow: g as Glow })}
            options={[
              { id: 'soft', label: 'Tenui' },
              { id: 'normal', label: 'Normali' },
              { id: 'strong', label: 'Intense' },
            ]}
          />
          <div className="mt-2">
            <Switch
              label="Luci in movimento"
              hint="Spegnilo se ti distrae o per consumare meno batteria."
              checked={look.motion}
              onChange={(motion) => set({ motion })}
            />
          </div>
        </Group>
      </div>
    </Dialog>
  );
}
