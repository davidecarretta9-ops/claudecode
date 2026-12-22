'use client';

import { PanelLeftClose, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { modelName } from '@/lib/catalog';
import { dayGroup, shortDate } from '@/lib/format';
import type { ChatSummary, User } from '@/lib/types';
import { cx, IconButton, Logo, Mark } from './ui';

export function Sidebar({
  chats,
  activeId,
  runningIds,
  user,
  onOpen,
  onNew,
  onRename,
  onDelete,
  onSettings,
  onCollapse,
}: {
  chats: ChatSummary[];
  activeId: string | null;
  runningIds: Set<string>;
  user: User;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (chat: ChatSummary) => void;
  onSettings: () => void;
  onCollapse: () => void;
}) {
  // Le date dipendono dal fuso orario del browser: si calcolano solo dopo il caricamento.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const groups = new Map<string, ChatSummary[]>();
  if (mounted) {
    for (const c of chats) {
      const g = dayGroup(c.updatedAt);
      groups.set(g, [...(groups.get(g) ?? []), c]);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between pt-3.5 pr-3 pb-3 pl-5">
        <span className="flex items-center gap-2.5 text-xl font-semibold tracking-[-0.02em]">
          <Logo size={22} /> Council
        </span>
        <IconButton label="Chiudi la barra laterale" onClick={onCollapse}>
          <PanelLeftClose size={18} />
        </IconButton>
      </div>

      <div className="px-3">
        <button
          type="button"
          onClick={onNew}
          className="press chip flex h-12 w-full items-center gap-2.5 rounded-full px-4 font-medium"
        >
          <Plus size={18} /> Nuova sessione
        </button>
      </div>

      <nav
        aria-label="Cronologia"
        className="mt-4 min-h-0 flex-1 overflow-y-auto px-3 pb-4 [mask-image:linear-gradient(transparent,#000_10px,#000_calc(100%-22px),transparent)]"
      >
        {mounted && !chats.length && (
          <p className="px-3 pt-2 text-[15px] text-muted">Le tue sessioni compariranno qui.</p>
        )}
        {[...groups].map(([label, items]) => (
          <section key={label} className="mb-4">
            <h2 className="px-3 pt-2 pb-1 text-sm font-medium text-muted">{label}</h2>
            <ul className="space-y-0.5">
              {items.map((c) => (
                <Item
                  key={c.id}
                  chat={c}
                  active={c.id === activeId}
                  running={runningIds.has(c.id)}
                  onOpen={() => onOpen(c.id)}
                  onRename={(t) => onRename(c.id, t)}
                  onDelete={() => onDelete(c)}
                />
              ))}
            </ul>
          </section>
        ))}
      </nav>

      <button
        type="button"
        onClick={onSettings}
        className="press m-2.5 flex items-center gap-3 rounded-[20px] p-2.5 text-left"
      >
        <span className="grid chip size-9 shrink-0 place-items-center rounded-full font-semibold uppercase">
          {user.email[0]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px]">{user.email}</span>
          <span className="block text-sm text-muted">Profilo e impostazioni</span>
        </span>
        <Settings size={18} className="shrink-0 text-muted" />
      </button>
    </div>
  );
}

function Item({
  chat,
  active,
  running,
  onOpen,
  onRename,
  onDelete,
}: {
  chat: ChatSummary;
  active: boolean;
  running: boolean;
  onOpen: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    const save = () => {
      const t = draft.trim();
      if (t && t !== chat.title) onRename(t);
      setDraft(null);
    };
    return (
      <li className="p-1">
        <input
          autoFocus
          aria-label="Nuovo titolo della sessione"
          value={draft}
          maxLength={120}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save();
            if (e.key === 'Escape') setDraft(null);
          }}
          className="field px-3 text-[15px]"
        />
      </li>
    );
  }

  const short = (name: string) => name.replace(/^(Claude|GPT)[- ]/, '');
  return (
    <li className={cx('group relative rounded-[18px]', active ? 'bg-fill-strong' : 'hover:bg-fill')}>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'page' : undefined}
        className="press block w-full rounded-[18px] px-3 py-2.5 text-left"
      >
        <span className="block truncate text-[15px] group-focus-within:pr-16 group-hover:pr-16 pointer-coarse:pr-16">
          {chat.title}
        </span>
        <span className="mt-0.5 flex items-center gap-2 text-[13px] text-muted">
          <Mark provider="openai" size={12} working={running} />
          <span className="truncate">{short(modelName('openai', chat.config.openaiModel))}</span>
          <Mark provider="anthropic" size={12} working={running} />
          <span className="truncate">{short(modelName('anthropic', chat.config.anthropicModel))}</span>
          <span className="ml-auto whitespace-nowrap">{shortDate(chat.updatedAt)}</span>
        </span>
      </button>
      <span className="absolute top-1.5 right-1.5 flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
        <IconButton label={`Rinomina “${chat.title}”`} small onClick={() => setDraft(chat.title)}>
          <Pencil size={15} />
        </IconButton>
        <IconButton label={`Elimina “${chat.title}”`} small onClick={onDelete}>
          <Trash2 size={15} />
        </IconButton>
      </span>
    </li>
  );
}
