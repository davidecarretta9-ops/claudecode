'use client';

import { X } from 'lucide-react';
import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Provider } from '@/lib/types';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const PROVIDER_TEXT: Record<Provider, string> = { openai: 'text-gpt', anthropic: 'text-claude' };

const HALF: Record<Provider, string> = {
  openai: 'M11 3a9 9 0 0 0 0 18z',
  anthropic: 'M13 3a9 9 0 0 1 0 18z',
};

/** Metà del disco: ChatGPT è la sinistra, Claude la destra. Insieme formano il logo. */
export function Mark({ provider, working, size = 16, className }: { provider: Provider; working?: boolean; size?: number; className?: string }) {
  return (
    <svg
      width={size / 2}
      height={size}
      viewBox={provider === 'openai' ? '1 1 11 22' : '12 1 11 22'}
      className={cx('shrink-0', PROVIDER_TEXT[provider], working && 'animate-think', className)}
      aria-hidden
    >
      <path d={HALF[provider]} fill="currentColor" />
    </svg>
  );
}

export function Logo({ size = 24, animate, working }: { size?: number; animate?: boolean; working?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="shrink-0 overflow-visible" aria-hidden>
      <path d={HALF.openai} className={cx('fill-gpt', animate && 'animate-meet-l', working && 'animate-think')} />
      <path
        d={HALF.anthropic}
        className={cx('fill-claude', animate && 'animate-meet-r', working && 'animate-think [animation-delay:-0.9s]')}
      />
    </svg>
  );
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANT: Record<Variant, string> = {
  primary: 'lift bg-text text-ink shadow-[0_8px_24px_-8px_rgb(255_255_255/0.35)]',
  secondary: 'chip',
  ghost: 'text-muted hover:text-text',
  danger: 'bg-danger/12 text-danger ring-1 ring-danger/45 ring-inset',
};

/** Aspetto di un pulsante, anche per i collegamenti. */
export const buttonClass = (variant: Variant = 'secondary') =>
  cx(
    'press inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 py-2 text-[15px] font-medium disabled:cursor-not-allowed disabled:opacity-45',
    VARIANT[variant],
  );

export function Button({
  variant = 'secondary',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={cx(buttonClass(variant), className)}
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
        small ? 'size-8' : 'size-10',
        'press grid shrink-0 place-items-center rounded-full text-muted hover:text-text disabled:opacity-45',
        className,
      )}
      {...props}
    />
  );
}

/** La finestra è già stata tolta dalla pagina: a uscire con l'animazione è una sua copia, senza funzioni. */
function fadeOut(ghost: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const dim = document.createElement('div');
  dim.className = 'sheet-dim sheet-dim-out fixed inset-0 z-40 pointer-events-none';
  if (ghost.classList.contains('sheet-clear')) dim.classList.add('sheet-clear');
  for (const el of ghost.querySelectorAll('[id], [name]')) {
    el.removeAttribute('id');
    el.removeAttribute('name');
  }
  ghost.classList.replace('sheet', 'sheet-out');
  ghost.classList.add('z-50', 'pointer-events-none');
  for (const el of [dim, ghost]) {
    el.inert = true;
    el.setAttribute('aria-hidden', 'true');
    document.body.append(el);
    setTimeout(() => el.remove(), 230);
  }
}

/** Finestra modale basata su <dialog>: blocco del focus e tasto Esc sono gestiti dal browser. */
export function Dialog({
  title,
  onClose,
  footer,
  width = 'max-w-lg',
  clear,
  children,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  width?: string;
  /** Non scurisce la pagina dietro. */
  clear?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    d.focus(); // il browser metterebbe il focus sul pulsante "Chiudi"
    return () => {
      const ghost = d.cloneNode(true) as HTMLElement;
      d.close();
      // In sviluppo React smonta e rimonta per prova: si anima solo se la finestra è sparita davvero.
      queueMicrotask(() => d.isConnected || fadeOut(ghost));
    };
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
        'sheet glass glass-dense fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] overflow-hidden rounded-[30px] text-text outline-none open:flex max-sm:mb-3',
        clear && 'sheet-clear',
        width,
      )}
    >
      <div className="flex min-h-0 w-full flex-col">
        <header className="flex items-center justify-between gap-4 pt-5 pr-4 pb-3 pl-6 sm:pl-7">
          <h2 className="text-[22px] leading-tight font-semibold">{title}</h2>
          <IconButton label="Chiudi" className="chip" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 sm:px-7">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-4">{footer}</footer>}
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
      className="flex w-full items-center justify-between gap-6 rounded-2xl py-2.5 text-left disabled:opacity-50"
    >
      <span>
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-sm text-muted">{hint}</span>}
      </span>
      <span className="relative h-7 w-[3.25rem] shrink-0 overflow-hidden rounded-full bg-fill-strong shadow-[inset_0_0_0_1px_rgb(255_255_255/0.18)]">
        <span
          className={cx(
            'absolute inset-0 rounded-full bg-text transition-opacity duration-300',
            checked ? 'opacity-100' : 'opacity-0',
          )}
        />
        <span
          className={cx(
            'absolute top-[3px] left-[3px] h-[22px] w-7 rounded-full shadow-md shadow-black/30 transition-[translate] duration-500 ease-bounce',
            checked ? 'translate-x-[18px] bg-ink' : 'bg-text',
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
