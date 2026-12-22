'use client';

import { Check } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { consumption, EFFORT_HINT, EFFORT_LABEL, MODELS } from '@/lib/catalog';
import type { CodeEffort, Provider } from '@/lib/types';
import { cx } from './ui';

export function Group({ title, className, children }: { title: ReactNode; className?: string; children: ReactNode }) {
  return (
    <fieldset className={className}>
      <legend className="mb-2.5 text-[17px] font-semibold tracking-[-0.018em]">{title}</legend>
      {children}
    </fieldset>
  );
}

export function Option({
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
        <span className={cx('block text-sm', !checked && 'text-muted')}>{hint}</span>
      </span>
    </label>
  );
}

/** Livelli di sforzo del modello scelto, con la spiegazione di quello attivo. */
export function EffortSelect<E extends CodeEffort>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: E;
  options: E[];
  onChange: (e: E) => void;
}) {
  const hint = useId();
  return (
    <div className="space-y-1.5">
      <label className="block space-y-1.5">
        <span className="block text-sm text-muted">{label}</span>
        <select value={value} onChange={(e) => onChange(e.target.value as E)} aria-describedby={hint} className="field">
          {options.map((e) => (
            <option key={e} value={e}>
              {EFFORT_LABEL[e]}
            </option>
          ))}
        </select>
      </label>
      <p id={hint} className="text-sm text-muted">
        {EFFORT_HINT[value]}
      </p>
    </div>
  );
}

/** Modello e sforzo di uno dei due. */
export function ModelFields<E extends CodeEffort>({
  provider,
  model,
  effort,
  efforts,
  onChange,
  stacked,
  prices = true,
}: {
  provider: Provider;
  model: string;
  effort: E;
  efforts: E[];
  onChange: (patch: { model?: string; effort?: E }) => void;
  /** Uno sotto l'altro anche su schermi larghi. */
  stacked?: boolean;
  /** Con gli abbonamenti non si paga a consumo: i prezzi non servono. */
  prices?: boolean;
}) {
  return (
    <div className={cx('grid gap-3', !stacked && 'sm:grid-cols-2')}>
      <label className="block space-y-1.5">
        <span className="block text-sm text-muted">{prices ? 'Modello (prezzo di entrata / uscita)' : 'Modello'}</span>
        <select value={model} onChange={(e) => onChange({ model: e.target.value })} className="field">
          {MODELS[provider].map((m) => (
            <option key={m.id} value={m.id}>
              {m.name + (prices ? ` (${m.price.input.toLocaleString('it-IT')} / ${m.price.output.toLocaleString('it-IT')} $)` : ` (${consumption(m, provider)})`)}
            </option>
          ))}
        </select>
      </label>
      <EffortSelect label="Sforzo" value={effort} options={efforts} onChange={(e) => onChange({ effort: e })} />
    </div>
  );
}

export function Segmented({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (id: string) => void;
  options: { id: string; label: string }[];
  /** Per chi usa un lettore di schermo, quando non c'è già un titolo. */
  label?: string;
}) {
  const name = useId();
  return (
    <div
      role={label && 'radiogroup'}
      aria-label={label}
      className="relative flex max-w-md rounded-full bg-black/25 p-1 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)]"
    >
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
