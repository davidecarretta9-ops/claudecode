'use client';

import { PanelLeftOpen, SlidersHorizontal, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, errorText } from '@/lib/api';
import { DEFAULT_CONFIG, EFFORT_LABEL, modelName, MODES, parseConfig } from '@/lib/catalog';
import { DEMO_QUESTION } from '@/lib/demo-question';
import type { NoticeCode, Social } from '@/lib/social';
import type { ChatSummary, Provider, SessionConfig, User } from '@/lib/types';
import { Composer } from './Composer';
import { ConfigDialog } from './ConfigDialog';
import { Settings } from './Settings';
import { Sidebar } from './Sidebar';
import { TurnView } from './TurnView';
import { Button, cx, Dialog, IconButton, Logo, Mark } from './ui';
import { useChats } from './useChats';

type OpenDialog =
  | { kind: 'config'; editing: boolean; sendAfter?: boolean }
  | { kind: 'settings' }
  | { kind: 'delete'; chat: ChatSummary }
  | null;

const EXAMPLES = [
  DEMO_QUESTION,
  'Conviene passare da un’applicazione unica ai microservizi con un team di 6 persone? Dammi un criterio per decidere.',
  'Trova i punti deboli di questo piano: lanciare un prodotto in tre paesi europei in 90 giorni con 50.000 euro.',
];

const isDesktop = () => window.matchMedia('(min-width: 768px)').matches;

export function Workspace({
  user,
  onUser,
  initialChats,
  socials,
  notice,
}: {
  user: User;
  onUser: (u: User) => void;
  initialChats: ChatSummary[];
  socials: Record<Social, boolean>;
  notice: NoticeCode | null;
}) {
  const { chats, turns, runningIds, load, addTurn, replaceChat, removeChat } = useChats(initialChats);
  const activeId = /^\/c\/([^/]+)/.exec(usePathname())?.[1] ?? null;
  const chat = chats.find((c) => c.id === activeId);
  const list = activeId ? turns[activeId] : undefined;

  const [dialog, setDialog] = useState<OpenDialog>(notice ? { kind: 'settings' } : null);
  const [settingsNotice, setSettingsNotice] = useState(notice);
  /** Configurazione confermata per una sessione che non ha ancora la prima domanda. */
  const [draft, setDraft] = useState<SessionConfig | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Su desktop la barra è aperta all'inizio, su telefono è chiusa.
  const [sidebar, setSidebar] = useState<{ desktop: boolean; mobile: boolean }>({ desktop: true, mobile: false });

  const running = !!activeId && runningIds.has(activeId);
  const config = activeId ? chat?.config : draft;
  const loaded = !!list;

  const go = useCallback((path: string) => {
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
    setError('');
    setSidebar((s) => ({ ...s, mobile: false }));
  }, []);

  useEffect(() => {
    if (!activeId || loaded) return;
    let current = true;
    load(activeId).catch((e) => {
      if (!current) return;
      if (e instanceof ApiError && e.status === 401) return window.location.assign('/');
      if (e instanceof ApiError && e.status === 404) window.history.replaceState(null, '', '/');
      setError(errorText(e));
    });
    return () => {
      current = false;
    };
  }, [activeId, loaded, load]);

  // ---------- Scorrimento: segue la risposta finché l'utente non torna indietro a leggere ----------
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastTop = useRef(0);
  useLayoutEffect(() => {
    stick.current = true;
  }, [activeId, list?.length]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !activeId) return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [activeId, loaded]);

  // ---------- Azioni ----------
  const attempt = useCallback(async (fn: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) window.location.assign('/');
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const createChat = (cfg: SessionConfig) =>
    attempt(async () => {
      const res = await api.createChat(cfg, text);
      addTurn(res.chat.id, res.turn, { chat: res.chat });
      setText('');
      setDraft(null);
      go(`/c/${res.chat.id}`);
    });

  function send() {
    if (activeId) {
      void attempt(async () => {
        const res = await api.ask(activeId, { question: text });
        addTurn(activeId, res.turn);
        setText('');
      });
    } else if (draft) void createChat(draft);
    else setDialog({ kind: 'config', editing: false, sendAfter: true });
  }

  function confirmConfig(cfg: SessionConfig) {
    const d = dialog;
    setDialog(null);
    if (d?.kind !== 'config') return;
    if (d.editing && activeId) {
      void attempt(async () => replaceChat((await api.updateChat(activeId, { config: cfg })).chat));
      return;
    }
    setDraft(cfg);
    if (d.sendAfter) void createChat(cfg);
    else go('/');
  }

  const retry = useCallback(() => {
    if (!activeId) return;
    void attempt(async () => {
      const res = await api.ask(activeId, { retry: true });
      addTurn(activeId, res.turn, { replaced: res.replaced });
    });
  }, [activeId, addTurn, attempt]);
  const openSettings = useCallback(() => setDialog({ kind: 'settings' }), []);
  const editConfig = useCallback(() => setDialog({ kind: 'config', editing: true }), []);
  const newSession = () => setDialog({ kind: 'config', editing: false });

  // Si riparte dall'ultima configurazione usata, se i suoi modelli esistono ancora.
  const suggested = parseConfig(config) ?? parseConfig(chats[0]?.config) ?? DEFAULT_CONFIG;
  const empty = !activeId;

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* Barra laterale: colonna su desktop, pannello sopra la pagina su telefono */}
      {sidebar.mobile && (
        <div
          className="fixed inset-0 z-20 bg-black/60 md:hidden"
          onClick={() => setSidebar((s) => ({ ...s, mobile: false }))}
        />
      )}
      <aside
        aria-label="Sessioni"
        className={cx(
          'fixed inset-y-0 left-0 z-30 w-72 border-r border-line transition-[transform,margin,visibility] duration-200 md:static md:translate-x-0',
          sidebar.mobile ? 'translate-x-0' : 'invisible -translate-x-full',
          sidebar.desktop ? 'md:visible' : 'md:invisible md:-ml-72',
        )}
      >
        <Sidebar
          chats={chats}
          activeId={activeId}
          runningIds={runningIds}
          user={user}
          onOpen={(id) => go(`/c/${id}`)}
          onNew={newSession}
          onRename={(id, title) => attempt(async () => replaceChat((await api.updateChat(id, { title })).chat))}
          onDelete={(c) => setDialog({ kind: 'delete', chat: c })}
          onSettings={openSettings}
          onCollapse={() => setSidebar((s) => (isDesktop() ? { ...s, desktop: false } : { ...s, mobile: false }))}
        />
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-14 items-center gap-2 border-b border-line px-2 py-1.5 sm:px-3">
          <IconButton
            label="Apri la barra laterale"
            className={cx(sidebar.desktop && 'md:hidden')}
            onClick={() => setSidebar((s) => (isDesktop() ? { ...s, desktop: true } : { ...s, mobile: true }))}
          >
            <PanelLeftOpen size={18} />
          </IconButton>
          {config ? (
            <ConfigSummary config={config} onClick={editConfig} />
          ) : (
            !activeId && (
              <Button variant="ghost" onClick={newSession}>
                <SlidersHorizontal size={16} /> Configura la sessione
              </Button>
            )
          )}
          {user.demo && (
            <button
              type="button"
              onClick={openSettings}
              title="Le risposte sono simulate. Apri le impostazioni per collegare le chiavi."
              className="ml-auto shrink-0 rounded-md border border-line px-2.5 py-1 text-sm text-muted hover:text-text"
            >
              Demo
            </button>
          )}
        </header>

        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            // Smette di seguire solo se è l'utente a tornare indietro, non se il testo si allunga.
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stick.current = true;
            else if (el.scrollTop < lastTop.current) stick.current = false;
            lastTop.current = el.scrollTop;
          }}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {empty ? (
            <Welcome onExample={setText} />
          ) : loaded ? (
            <div className="mx-auto max-w-4xl space-y-12 px-4 py-8 sm:px-6">
              {list.map((t, i) => (
                <TurnView
                  key={t.id}
                  turn={t}
                  isLast={i === list.length - 1}
                  showMetrics={user.showMetrics}
                  onRetry={retry}
                  onSettings={openSettings}
                  onConfig={editConfig}
                />
              ))}
            </div>
          ) : (
            <div className="grid h-full place-items-center" role="status" aria-label="Caricamento della sessione">
              <Logo size={32} working />
            </div>
          )}
        </div>

        <div className="mx-auto w-full max-w-4xl px-3 pt-2 pb-3 sm:px-6">
          {error && (
            <div
              role="alert"
              className="mb-2 flex items-center gap-3 rounded-lg border border-danger/40 py-1 pr-1 pl-3.5 text-[15px]"
            >
              <span className="flex-1">{error}</span>
              <IconButton label="Chiudi avviso" onClick={() => setError('')}>
                <X size={16} />
              </IconButton>
            </div>
          )}
          <Composer
            value={text}
            onChange={setText}
            onSend={send}
            onStop={() => {
              const t = list?.find((x) => x.status === 'running');
              if (t) void api.stop(t.id).catch((e) => setError(errorText(e)));
            }}
            running={running}
            busy={busy || (!!activeId && !loaded)}
            focusKey={`${activeId}${draft ? 1 : 0}`}
          />
        </div>
      </main>

      {dialog?.kind === 'config' && (
        <ConfigDialog
          initial={suggested}
          editing={dialog.editing && !!activeId}
          user={user}
          onConfirm={confirmConfig}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'settings' && (
        <Settings
          user={user}
          socials={socials}
          notice={settingsNotice}
          onUser={onUser}
          onClose={() => {
            setDialog(null);
            setSettingsNotice(null);
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <Dialog
          title="Eliminare la sessione?"
          width="max-w-md"
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Annulla
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const { id } = dialog.chat;
                  setDialog(null);
                  void attempt(async () => {
                    await removeChat(id);
                    if (id === activeId) go('/');
                  });
                }}
              >
                Elimina
              </Button>
            </>
          }
        >
          <p className="text-muted">
            “{dialog.chat.title}” e tutte le sue risposte verranno eliminate. Non si può annullare.
          </p>
        </Dialog>
      )}
    </div>
  );
}

/** Riepilogo sempre visibile in alto: modelli, sforzo e modalità. Un clic apre il dettaglio. */
function ConfigSummary({ config, onClick }: { config: SessionConfig; onClick: () => void }) {
  const entry = (p: Provider, model: string, effort: string) => (
    <span className="flex min-w-0 items-center gap-2">
      <Mark provider={p} size={16} />
      <span className="truncate font-medium">{modelName(p, model).replace(/^Claude /, '')}</span>
      <span className="text-muted">{effort}</span>
    </span>
  );
  return (
    <button
      type="button"
      onClick={onClick}
      title="Vedi o modifica la configurazione"
      className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-0.5 rounded-lg px-2.5 py-1.5 text-left text-[15px] hover:bg-hover max-sm:text-sm"
    >
      {entry('openai', config.openaiModel, EFFORT_LABEL[config.openaiEffort])}
      {entry('anthropic', config.anthropicModel, EFFORT_LABEL[config.anthropicEffort])}
      <span className="flex items-center gap-2 text-muted max-lg:hidden">
        {MODES.find((m) => m.id === config.mode)?.label}
      </span>
      <SlidersHorizontal size={15} className="text-faint max-sm:hidden" aria-label="Modifica" />
    </button>
  );
}

function Welcome({ onExample }: { onExample: (t: string) => void }) {
  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-5 py-10">
      <Logo size={44} animate />
      <h1 className="mt-5 text-3xl leading-tight font-semibold">Quale problema mettiamo sul tavolo?</h1>
      <p className="mt-3 max-w-prose text-lg text-muted">
        ChatGPT e Claude lo analizzano ciascuno per conto proprio, si correggono a vicenda e ti danno una risposta sola.
        Servono da uno a diversi minuti: tienilo per le domande difficili.
      </p>
      <h2 className="mt-9 mb-1 text-[15px] text-faint">Esempi</h2>
      <ul className="divide-y divide-line border-y border-line">
        {EXAMPLES.map((q) => (
          <li key={q}>
            <button
              type="button"
              onClick={() => onExample(q)}
              className="w-full py-3 text-left leading-snug text-muted transition-colors hover:text-text"
            >
              {q}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
