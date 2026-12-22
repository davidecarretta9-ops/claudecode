'use client';

import { Check, Pipette } from 'lucide-react';
import { useId, type CSSProperties, type ReactNode } from 'react';
import { COLORS, isColor, lookVars, readable, SCENES, type Look } from '@/lib/look';
import { cx } from './ui';

const DOT = 'press relative grid size-11 place-items-center rounded-full has-focus-visible:outline-2 has-focus-visible:outline-offset-1';
const dotRing = (on: boolean) => cx('grid size-8 place-items-center rounded-full', on && 'ring-2 ring-text ring-offset-3 ring-offset-tone');

/** Colori pronti, più uno a piacere. */
export function ColorPicker({
  label,
  value,
  onChange,
  auto,
}: {
  label: string;
  /** Assente: vale `auto`. */
  value?: string;
  onChange: (hex: string | undefined) => void;
  /** Scelta "nessun colore", con il suo aspetto. */
  auto?: { label: string; background: string };
}) {
  const name = useId();
  const own = !!value && !COLORS.some((c) => c.hex === value);
  const dot = (title: string, background: string, checked: boolean, hex?: string) => (
    <label key={title} title={title} className={DOT}>
      <input type="radio" name={name} aria-label={title} checked={checked} onChange={() => onChange(hex)} className="sr-only" />
      <span className={dotRing(checked)} style={{ background }}>
        {checked && <Check size={16} strokeWidth={3} className="text-ink" />}
      </span>
    </label>
  );
  return (
    <div role="group" aria-label={label} className="-mx-1.5 flex flex-wrap">
      {auto && dot(auto.label, auto.background, !value)}
      {COLORS.map((c) => dot(c.name, c.hex, value === c.hex, c.hex))}
      <Custom label={`${label}: altro colore`} value={own ? value : undefined} onChange={onChange} />
    </div>
  );
}

function Custom({ label, value, onChange }: { label: string; value?: string; onChange: (hex: string) => void }) {
  return (
    <label title="Altro colore" className={DOT}>
      <input
        type="color"
        aria-label={label}
        value={value ?? '#808080'}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 size-full opacity-0"
      />
      <span className={cx(dotRing(!!value), !value && 'chip')} style={value ? { background: readable(value) } : undefined}>
        <Pipette size={15} className={value ? 'text-ink' : 'text-muted'} />
      </span>
    </label>
  );
}

/** Finché non si sceglie un colore: tutte le tinte. */
const ANY = 'linear-gradient(100deg, #1d6f66, #2f4f9c, #6f3f97, #a03a5f, #a5622c)';

/** Ambienti in miniatura. */
export function ScenePicker({
  look,
  value,
  onChange,
  same,
}: {
  look: Look;
  /** Null: vale `same`. */
  value: string | null;
  onChange: (scene: string | null) => void;
  /** Scelta "nessun ambiente proprio": nome e ambiente che ne risulta. */
  same?: { label: string; scene: string };
}) {
  const name = useId();
  const own = value !== null && isColor(value);
  const tile = (key: string, label: string, scene: string, checked: boolean, input: ReactNode) => (
    <label key={key} className="press block rounded-[18px] has-focus-visible:outline-2 has-focus-visible:outline-offset-2">
      {input}
      <span
        className={cx(
          'scene grid h-16 place-items-center overflow-hidden rounded-[16px] ring-inset',
          checked ? 'ring-2 ring-text' : 'ring-1 ring-line',
        )}
        style={scene ? (lookVars(look, scene) as CSSProperties) : { background: ANY }}
      >
        {checked ? <Check size={18} strokeWidth={2.6} /> : key === 'own' && <Pipette size={16} />}
      </span>
      <span className={cx('block px-1 pt-1.5 pb-1 text-center text-sm leading-tight', !checked && 'text-muted')}>{label}</span>
    </label>
  );
  const radio = (label: string, checked: boolean, scene: string | null) => (
    <input type="radio" name={name} aria-label={label} checked={checked} onChange={() => onChange(scene)} className="sr-only" />
  );
  return (
    <div role="group" aria-label="Ambiente" className="grid grid-cols-[repeat(auto-fill,minmax(6.25rem,1fr))] gap-2.5">
      {same && tile('same', same.label, same.scene, value === null, radio(same.label, value === null, null))}
      {SCENES.map((s) => tile(s.id, s.label, s.id, value === s.id, radio(s.label, value === s.id, s.id)))}
      {tile(
        'own',
        'Il tuo colore',
        own ? value : '',
        own,
        <input
          type="color"
          aria-label="Ambiente dal tuo colore"
          value={own ? value : '#7a5cc8'}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 z-1 size-full opacity-0"
        />,
      )}
    </div>
  );
}
