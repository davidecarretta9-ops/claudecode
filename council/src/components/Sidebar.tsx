'use client';

import { Palette, PanelLeftClose, Pencil, Plus, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { chatTeam, modelName, modelOf } from '@/lib/catalog';
import { dayGroup, shortDate } from '@/lib/format';
import type { BotSummary } from '@/lib/bots';
import { folderName, type CodeSessionSummary } from '@/lib/code';
import type { TokenReport } from '@/lib/tokens';
import type { ChatSummary, User } from '@/lib/types';
import { BotFace } from './BotFace';
import { Segmented } from './form';
import { TokenMeter } from './Tokens';
import { cx, IconButton, Logo, Mark } from './ui';

export type Area = 'chat' | 'code';

export function Sidebar({
  area,
  onArea,
  code,
  activeCodeId,
  onOpenCode,
  onRenameCode,
  onDeleteCode,
  chats,
  activeId,
  runningIds,
  bots,
  activeBotId,
  user,
  onOpen,
  onOpenBot,
  onNewBot,
  onNew,
  onRename,
  onDelete,
  tokens,
  onTokens,
  onSettings,
  onLook,
  onCollapse,
}: {
  area: Area;
  onArea: (a: Area) => void;
  code: CodeSessionSummary[];
  activeCodeId: string | null;
  onOpenCode: (id: string) => void;
  onRenameCode: (id: string, title: string) => void;
  onDeleteCode: (s: CodeSessionSummary) => void;
  chats: ChatSummary[];
  activeId: string | null;
  runningIds: Set<string>;
  bots: BotSummary[];
  activeBotId: string | null;
  user: User;
  onOpen: (id: string) => void;
  onOpenBot: (id: string) => void;
  onNewBot: () => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (chat: ChatSummary) => void;
  /** Assente finché non arriva il primo conteggio, o se l'utente ha nascosto i token. */
  tokens: TokenReport | null;
  onTokens: () => void;
  onSettings: () => void;
  onLook: () => void;
  onCollapse: () => void;
}) {
  // Le date dipendono dal fuso orario del browser: si calcolano solo dopo il caricamento.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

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

      <div className="space-y-3 px-3">
        <Segmented
          label="Modalità"
          value={area}
          onChange={(a) => onArea(a as Area)}
          options={[
            { id: 'chat', label: 'Chat' },
            { id: 'code', label: 'Code' },
          ]}
        />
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
        {area === 'chat' && (
          <section className="mb-4">
            <div className="flex items-center justify-between pl-3">
              <h2 className="text-sm font-medium text-muted">Bot</h2>
              <IconButton label="Nuovo bot" small onClick={onNewBot}>
                <Plus size={16} />
              </IconButton>
            </div>
            {bots.length ? (
              <ul className="space-y-0.5">
                {bots.map((b) => (
                  <BotItem key={b.id} bot={b} active={b.id === activeBotId} onOpen={() => onOpenBot(b.id)} />
                ))}
              </ul>
            ) : (
              <button
                type="button"
                onClick={onNewBot}
                className="press block w-full rounded-[18px] px-3 py-2 text-left text-[15px] text-muted hover:text-text"
              >
                Creane uno: lavora in background e ti scrive lui.
              </button>
            )}
          </section>
        )}

        {mounted && !(area === 'chat' ? chats : code).length && (
          <p className="px-3 pt-2 text-[15px] text-muted">Le tue sessioni compariranno qui.</p>
        )}
        {mounted &&
          area === 'chat' &&
          byDay(chats).map(([label, items]) => (
            <Day key={label} label={label}>
              {items.map((c) => (
                <Item
                  key={c.id}
                  title={c.title}
                  active={c.id === activeId}
                  onOpen={() => onOpen(c.id)}
                  onRename={(t) => onRename(c.id, t)}
                  onDelete={() => onDelete(c)}
                >
                  {chatTeam(c.config).map((provider) => (
                    <Fragment key={provider}>
                      <Mark provider={provider} size={12} working={runningIds.has(c.id)} />
                      <span className="truncate">{short(modelName(provider, modelOf(c.config, provider).model))}</span>
                    </Fragment>
                  ))}
                  <span className="ml-auto whitespace-nowrap">{shortDate(c.updatedAt)}</span>
                </Item>
              ))}
            </Day>
          ))}
        {mounted &&
          area === 'code' &&
          byDay(code).map(([label, items]) => (
            <Day key={label} label={label}>
              {items.map((s) => (
                <Item
                  key={s.id}
                  title={s.title}
                  active={s.id === activeCodeId}
                  onOpen={() => onOpenCode(s.id)}
                  onRename={(t) => onRenameCode(s.id, t)}
                  onDelete={() => onDeleteCode(s)}
                >
                  {s.config.partner ? (
                    <Logo size={12} working={!!s.runningId && !s.asking} />
                  ) : (
                    <Mark provider={s.config.provider} size={12} working={!!s.runningId && !s.asking} />
                  )}
                  {s.asking ? (
                    <span className="truncate font-medium text-text">Aspetta il tuo permesso</span>
                  ) : (
                    <span className="truncate">{folderName(s.config.folder)}</span>
                  )}
                  <span className="ml-auto whitespace-nowrap">{shortDate(s.updatedAt)}</span>
                </Item>
              ))}
            </Day>
          ))}
      </nav>

      {tokens && <TokenMeter report={tokens} onOpen={onTokens} />}
      <div className="m-2.5 flex items-center gap-1">
        <button
          type="button"
          onClick={onSettings}
          className="press flex min-w-0 flex-1 items-center gap-3 rounded-[20px] p-2.5 text-left"
        >
          <span className="grid chip size-9 shrink-0 place-items-center rounded-full font-semibold uppercase">
            {user.email[0]}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px]">{user.email}</span>
            <span className="block truncate text-sm text-muted">Profilo e impostazioni</span>
          </span>
        </button>
        <IconButton label="Aspetto" onClick={onLook}>
          <Palette size={18} />
        </IconButton>
      </div>
    </div>
  );
}

const short = (name: string) => name.replace(/^(Claude|GPT)[- ]/, '');

function byDay<T extends { updatedAt: number }>(list: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const x of list) {
    const day = dayGroup(x.updatedAt);
    groups.set(day, [...(groups.get(day) ?? []), x]);
  }
  return [...groups];
}

function Day({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="mb-4">
      <h2 className="px-3 pt-2 pb-1 text-sm font-medium text-muted">{label}</h2>
      <ul className="space-y-0.5">{children}</ul>
    </section>
  );
}

function BotItem({ bot, active, onOpen }: { bot: BotSummary; active: boolean; onOpen: () => void }) {
  const line = bot.doing ?? bot.last?.text.replace(/[*_`#>]/g, '') ?? '';
  return (
    <li className={cx('rounded-[18px]', active ? 'bg-fill-strong' : 'hover:bg-fill')}>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'page' : undefined}
        className="press flex w-full items-center gap-3 rounded-[18px] px-3 py-2 text-left"
      >
        <BotFace bot={bot} size={30} working={!!bot.doing} asleep={!bot.active} />
        <span className="min-w-0 flex-1">
          <span className={cx('block truncate text-[15px]', bot.unread > 0 && 'font-semibold')}>{bot.name}</span>
          <span className="block truncate text-[13px] text-muted">{line || '\u00a0'}</span>
        </span>
        {bot.unread > 0 && (
          <span className="grid h-5 min-w-5 shrink-0 animate-pop place-items-center rounded-full bg-text px-1.5 text-xs font-semibold text-ink tabular-nums">
            {bot.unread}
            <span className="sr-only"> da leggere</span>
          </span>
        )}
      </button>
    </li>
  );
}

function Item({
  title,
  active,
  onOpen,
  onRename,
  onDelete,
  children,
}: {
  title: string;
  active: boolean;
  onOpen: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  /** Seconda riga. */
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    const save = () => {
      const t = draft.trim();
      if (t && t !== title) onRename(t);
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

  return (
    <li className={cx('group relative rounded-[18px]', active ? 'bg-fill-strong' : 'hover:bg-fill')}>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'page' : undefined}
        className="press block w-full rounded-[18px] px-3 py-2.5 text-left"
      >
        <span className="block truncate text-[15px] group-focus-within:pr-16 group-hover:pr-16 pointer-coarse:pr-16">
          {title}
        </span>
        <span className="mt-0.5 flex items-center gap-2 text-[13px] text-muted">
          {children}
        </span>
      </button>
      <span className="absolute top-1.5 right-1.5 flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
        <IconButton label={`Rinomina “${title}”`} small onClick={() => setDraft(title)}>
          <Pencil size={15} />
        </IconButton>
        <IconButton label={`Elimina “${title}”`} small onClick={onDelete}>
          <Trash2 size={15} />
        </IconButton>
      </span>
    </li>
  );
}
