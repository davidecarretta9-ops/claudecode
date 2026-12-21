'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Provider } from '@/lib/types';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const PROVIDER_TEXT: Record<Provider, string> = { openai: 'text-gpt', anthropic: 'text-claude' };

const HALF: Record<Provider, string> = {
  openai: 'M11 3a9 9 0 0 0 0 18z',
  anthropic: 'M13 3a9 9 0 0 1 0 18z',
};

/** Metà del disco: ChatGPT è la sinistra, Claude la destra. Insieme formano il logo. */
export function Mark({ provider, working, size = 16 }: { provider: Provider; working?: boolean; size?: number }) {
  return (
    <svg
      width={size / 2}
      height={size}
      viewBox={provider === 'openai' ? '1 1 11 22' : '12 1 11 22'}
      className={cx('shrink-0', PROVIDER_TEXT[provider], working && 'animate-think')}
      aria-hidden
    >
      <path d={HALF[provider]} fill="currentColor" />
    </svg>
  );
}

export function Logo({ size = 24, animate, working }: { size?: number; animate?: boolean; working?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="shrink-0 overflow-visible" aria-hidden>
      <path
        d={HALF.openai}
        className={cx('fill-gpt', animate && 'animate-meet-l', working && 'animate-think')}
      />
      <path
        d={HALF.anthropic}
        className={cx('fill-claude', animate && 'animate-meet-r', working && 'animate-think [animation-delay:-0.9s]')}
      />
    </svg>
  );
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANT: Record<Variant, string> = {
  primary: 'bg-text text-side hover:bg-white',
  secondary: 'border border-line hover:bg-hover',
  ghost: 'text-muted hover:bg-hover hover:text-text',
  danger: 'border border-danger/50 text-danger hover:bg-danger/10',
};

export function Button({
  variant = 'secondary',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-[15px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
        VARIANT[variant],
        className,
      )}
      {...props}
    />
  );
}

/** Pulsante con sola icona: `label` è obbligatoria per chi usa un lettore di schermo. */
export function IconButton({
  label,
  small,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; small?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        small ? 'size-8' : 'size-9',
        'grid shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-text disabled:opacity-45',
        className,
      )}
      {...props}
    />
  );
}

/** Finestra modale basata su <dialog>: blocco del focus e tasto Esc sono gestiti dal browser. */
export function Dialog({
  title,
  onClose,
  footer,
  width = 'max-w-lg',
  children,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  width?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    d.focus(); // il browser metterebbe il focus sul pulsante "Chiudi"
    return () => d.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      tabIndex={-1}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
      className={cx(
        'm-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-line bg-ink text-text shadow-2xl shadow-black/50 outline-none open:flex',
        width,
      )}
    >
      <div className="flex min-h-0 w-full flex-col">
        <header className="flex items-center justify-between gap-4 py-3 pr-3 pl-5">
          <h2 className="text-lg font-semibold">{title}</h2>
          <IconButton label="Chiudi" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-5">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </dialog>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-6 rounded-lg py-2 text-left disabled:opacity-50"
    >
      <span>
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-sm text-muted">{hint}</span>}
      </span>
      <span
        className={cx('relative h-6 w-10 shrink-0 rounded-full transition-colors', checked ? 'bg-text' : 'bg-line')}
      >
        <span
          className={cx(
            'absolute top-1 left-1 size-4 rounded-full transition-transform',
            checked ? 'translate-x-4 bg-ink' : 'bg-text',
          )}
        />
      </span>
    </button>
  );
}

export function ErrorText({ children, id }: { children: ReactNode; id?: string }) {
  return children ? (
    <p id={id} role="alert" className="text-sm text-danger">
      {children}
    </p>
  ) : null;
}
