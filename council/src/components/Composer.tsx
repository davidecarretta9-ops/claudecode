'use client';

import { ArrowUp, Square } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running,
  busy,
  focusKey,
  label = 'Domanda',
  placeholder = 'Descrivi un problema difficile',
  stopLabel = 'Interrompi la discussione',
  hint = 'Invio per inviare, Maiusc + Invio per andare a capo. I modelli possono sbagliare: verifica le informazioni importanti.',
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  /** I modelli stanno lavorando a questa sessione. */
  running: boolean;
  /** Invio in corso. */
  busy: boolean;
  /** Quando cambia, il cursore torna nel campo di testo. */
  focusKey: string;
  label?: string;
  placeholder?: string;
  stopLabel?: string;
  hint?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  // Si alza insieme al testo, fino a un terzo circa dello schermo.
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useLayoutEffect(() => {
    // Su telefono aprirebbe la tastiera senza che nessuno l'abbia chiesto.
    if (matchMedia('(pointer: fine)').matches) ref.current?.focus();
  }, [focusKey]);

  const canSend = !running && !busy && !!value.trim();
  return (
    <div>
      <div className="glass flex items-end gap-2 rounded-[30px] p-2 pl-5">
        <textarea
          ref={ref}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (canSend) onSend();
          }}
          aria-label={label}
          placeholder={placeholder}
          className="max-h-[35dvh] min-h-11 flex-1 resize-none bg-transparent py-2 text-[17px] leading-relaxed outline-none placeholder:text-faint"
        />
        {running ? (
          <button
            type="button"
            onClick={onStop}
            aria-label={stopLabel}
            title={stopLabel}
            key="stop"
            className="press grid size-11 shrink-0 animate-pop place-items-center rounded-full bg-text text-ink"
          >
            <Square size={15} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onSend}
            disabled={!canSend}
            aria-label="Invia"
            title="Invia"
            key="send"
            className="press grid size-11 shrink-0 animate-pop place-items-center rounded-full bg-text text-ink disabled:bg-fill-strong disabled:text-faint"
          >
            <ArrowUp size={20} />
          </button>
        )}
      </div>
      <p className="mt-2 hidden text-center text-sm text-faint sm:block">{hint}</p>
    </div>
  );
}
