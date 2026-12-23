'use client';

import { AlertTriangle, ArrowUp, Plus, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fileUrl } from '@/lib/attachments';
import { KindIcon } from './Attachments';
import { cx, Mark } from './ui';
import type { Draft, useAttachments } from './useAttachments';

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running,
  busy,
  files,
  attach = true,
  focusKey,
  guide,
  label = 'Domanda',
  placeholder = 'Descrivi un problema difficile',
  stopLabel = 'Interrompi la discussione',
  hint = 'Maiusc + Invio per andare a capo. I modelli possono sbagliare: verifica.',
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  /** I modelli stanno lavorando a questa sessione. */
  running: boolean;
  /** Invio in corso. */
  busy: boolean;
  files: ReturnType<typeof useAttachments>;
  /** Falso dove gli allegati non si possono usare. */
  attach?: boolean;
  /** Quando cambia, il cursore torna nel campo di testo. */
  focusKey: string;
  /** Se Claude decide prima come procedere. Assente se i modelli non lavorano così. */
  guide?: { on: boolean; set: (on: boolean) => void; worker: string };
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

  const picker = useRef<HTMLInputElement>(null);
  const over = useDrop(attach ? files.add : undefined);
  const canSend = !running && !busy && !files.blocked && !!(value.trim() || files.items.length);
  return (
    <div>
      <div className={cx('glass rounded-[30px] p-2', over && 'ring-2 ring-text/60')}>
        {over && <p className="px-3 pt-1 pb-2 text-center font-medium">Lascia qui i file per allegarli</p>}
        {files.items.length > 0 && (
          <ul aria-label="Allegati" className="flex max-h-[30dvh] flex-wrap gap-2 overflow-y-auto px-1 pt-1 pb-2">
            {files.items.map((d) => (
              <Chip key={d.key} draft={d} onRemove={() => files.remove(d.key)} />
            ))}
          </ul>
        )}
        {files.problem && (
          <p role="alert" className="flex items-start gap-2 px-3 pb-2 text-[15px]">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-danger" /> {files.problem}
          </p>
        )}
        <div className="flex items-end gap-1.5">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              files.add([...(e.target.files ?? [])]);
              e.target.value = ''; // così si può scegliere di nuovo lo stesso file
            }}
          />
          {attach ? (
            <button
              type="button"
              onClick={() => picker.current?.click()}
              aria-label="Allega immagini, audio, video o file"
              title="Allega immagini, audio, video o file"
              className="press grid size-11 shrink-0 place-items-center rounded-full text-muted hover:text-text"
            >
              <Plus size={22} />
            </button>
          ) : (
            <span className="w-3" />
          )}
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
            onPaste={(e) => {
              const pasted = [...e.clipboardData.files];
              // Word ed Excel copiano insieme testo e immagine: in quel caso serve il testo.
              if (!attach || !pasted.length || e.clipboardData.types.includes('text/plain')) return;
              e.preventDefault();
              files.add(pasted);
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
      </div>
      <div className="mt-2 flex items-center justify-center gap-3">
        {guide && (
          <button
            type="button"
            role="switch"
            aria-checked={guide.on}
            onClick={() => guide.set(!guide.on)}
            title={guide.on ? `Claude decide come procedere, poi lavora ${guide.worker}` : `Lavora subito ${guide.worker}: consuma molto meno`}
            className={cx('chip press flex min-h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm', guide.on ? 'text-text' : 'text-muted')}
          >
            <Mark provider={guide.on ? 'anthropic' : 'openai'} size={14} />
            {guide.on ? 'Prima decide Claude' : `Solo ${guide.worker}`}
          </button>
        )}
        <p className="hidden text-center text-sm text-faint sm:block">{hint}</p>
      </div>
    </div>
  );
}

/** Un allegato in preparazione o pronto. */
function Chip({ draft: d, onRemove }: { draft: Draft; onRemove: () => void }) {
  const picture = d.file && (d.kind === 'image' ? fileUrl(d.file.id, 'view') : d.kind === 'video' ? fileUrl(d.file.id, 0) : null);
  const status = d.error ?? d.progress ?? d.file?.note;
  return (
    <li
      className={cx(
        'chip flex max-w-full animate-pop items-center gap-2.5 rounded-[18px] p-1.5 text-[15px]',
        d.error && 'ring-1 ring-danger/45',
      )}
    >
      {picture ? (
        <img src={picture} alt="" className="size-10 shrink-0 rounded-xl object-cover" />
      ) : (
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-fill text-muted">
          {d.error ? <AlertTriangle size={18} className="text-danger" /> : <KindIcon kind={d.kind} size={18} />}
        </span>
      )}
      <span className="min-w-0 max-w-64 flex-1 leading-snug">
        <span className="block truncate font-medium">{d.name}</span>
        {status && (
          <span role="status" className={cx('block text-sm text-muted', !d.error && !d.file && 'animate-think')}>
            {status}
          </span>
        )}
      </span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Togli ${d.name}`}
        title="Togli"
        className="press grid size-9 shrink-0 place-items-center rounded-full text-muted hover:text-text"
      >
        <X size={16} />
      </button>
    </li>
  );
}

/**
 * I file si possono trascinare in qualunque punto della pagina, tranne quando è aperta una finestra.
 * Senza `onFiles` i file lasciati sulla pagina si ignorano.
 */
function useDrop(onFiles?: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(onFiles);
  latest.current = onFiles;
  useEffect(() => {
    const allowed = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files') && !document.querySelector('dialog[open]');
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault(); // altrimenti il browser aprirebbe il file al posto di Council
      setOver(!!latest.current && allowed(e));
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setOver(false);
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      setOver(false);
      if (allowed(e)) latest.current?.([...e.dataTransfer.files]);
    };
    addEventListener('dragover', enter);
    addEventListener('dragleave', leave);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragover', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('drop', drop);
    };
  }, []);
  return over;
}
