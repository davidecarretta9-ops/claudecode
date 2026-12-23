'use client';

import { PanelLeftOpen, SlidersHorizontal, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, ApiError, errorText } from '@/lib/api';
import { needsGuide } from '@/lib/task';
import { useMissing } from './Access';
import { chatTeam, DEFAULT_CONFIG, EFFORT_LABEL, modelName, MODES, parseConfig, startFrom } from '@/lib/catalog';
import { DEMO_QUESTION } from '@/lib/demo-question';
import type { BotSummary } from '@/lib/bots';
import type { CodeSessionSummary } from '@/lib/code';
import type { NoticeCode, Social } from '@/lib/social';
import type { ChatSummary, Provider, SessionConfig, User } from '@/lib/types';
import { BotDialog, type BotPatch } from './BotDialog';
import { BotRoom } from './BotRoom';
import { CodeRoom } from './CodeRoom';
import { Composer } from './Composer';
import { ConfigDialog } from './ConfigDialog';
import { Lights, LookStyle } from './Lights';
import { LookDialog } from './LookDialog';
import { glide } from './motion';
import { Settings } from './Settings';
import { Sidebar, type Area } from './Sidebar';
import { TokenDialog, TokensHere } from './Tokens';
import { TurnView } from './TurnView';
import { Button, cx, Dialog, IconButton, Logo, Mark } from './ui';
import { useBots } from './useBots';
import { useChats } from './useChats';
import { useAttachments } from './useAttachments';
import { useCode } from './useCode';
import { useFollow } from './useFollow';
import { useLook } from './useLook';
import { useTokens } from './useTokens';

type OpenDialog =
  | { kind: 'config'; editing: boolean; sendAfter?: boolean }
  | { kind: 'settings' }
  | { kind: 'tokens' }
  | { kind: 'look'; area: Area }
  | { kind: 'delete'; chat: ChatSummary }
  | { kind: 'delete-code'; session: CodeSessionSummary }
  | { kind: 'bot'; id?: string }
  | { kind: 'delete-bot'; bot: BotSummary }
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
  initialBots,
  initialCode,
  codeBlocked,
  socials,
  notice,
}: {
  user: User;
  onUser: (u: User) => void;
  initialChats: ChatSummary[];
  initialBots: BotSummary[];
  initialCode: CodeSessionSummary[];
  codeBlocked: string | null;
  socials: Record<Social, boolean>;
  notice: NoticeCode | null;
}) {
  const { chats, turns, runningIds, load, addTurn, replaceChat, removeChat } = useChats(initialChats);
  const pathname = usePathname();
  const activeId = /^\/c\/([^/]+)/.exec(pathname)?.[1] ?? null;
  const activeBotId = /^\/b\/([^/]+)/.exec(pathname)?.[1] ?? null;
  const area: Area = /^\/code(\/|$)/.test(pathname) ? 'code' : 'chat';
  const activeCodeId = /^\/code\/([^/]+)/.exec(pathname)?.[1] ?? null;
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

  const { change: changeLook, error: lookError } = useLook(user, onUser);

  const running = !!activeId && runningIds.has(activeId);
  const config = activeId ? chat?.config : draft;
  const loaded = !!list;

  /** `keepSidebar`: su telefono la barra resta aperta, per scegliere subito una sessione. */
  const go = useCallback((path: string, keepSidebar = false) => {
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
    setError('');
    if (!keepSidebar) setSidebar((s) => ({ ...s, mobile: false }));
  }, []);

  const openBot = useCallback((id: string) => go(`/b/${id}`), [go]);
  const { bots, threads, load: loadBot, apply: applyBot, put: putBot, remove: removeBot } = useBots(
    initialBots,
    activeBotId,
    openBot,
  );
  const bot = bots.find((b) => b.id === activeBotId);
  const code = useCode(initialCode);
  const codeSession = code.sessions.find((s) => s.id === activeCodeId);
  useEffect(() => {
    if (activeCodeId && !codeSession) window.history.replaceState(null, '', '/code');
  }, [activeCodeId, codeSession]);
  useEffect(() => {
    if (activeBotId && !bot) window.history.replaceState(null, '', '/'); // eliminato, o indirizzo sbagliato
  }, [activeBotId, bot]);
  const unread = bots.reduce((n, b) => n + b.unread, 0);
  useEffect(() => {
    document.title = unread ? `(${unread}) Council` : 'Council';
  }, [unread]);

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

  const { scroller, dock, onScroll, stopFollowing } = useFollow(activeId, list?.length, loaded);

  /** Su desktop la colonna si ricentra: gli elementi `data-slide` scivolano nella posizione nuova. */
  function toggleSidebar(open: boolean) {
    if (!isDesktop()) return setSidebar((s) => ({ ...s, mobile: open }));
    const centre = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2;
    };
    const before = [...document.querySelectorAll('[data-slide]')].map((el) => [el, centre(el)] as const);
    flushSync(() => setSidebar((s) => ({ ...s, desktop: open })));
    const moves = before.map(([el, x]) => [el, x - centre(el)] as const);
    for (const [el, d] of moves) glide(el, 'X', d);
  }

  const files = useAttachments();
  /** Se Claude decide prima come procedere. Vuoto finché l'utente non sceglie: vale per una richiesta sola. */
  const [guide, setGuide] = useState<boolean>();
  useEffect(() => setGuide(undefined), [activeId]);
  const tokens = useTokens(activeCodeId ?? activeBotId ?? activeId, user.showMetrics && !user.demo);
  const openTokens = useCallback(() => setDialog({ kind: 'tokens' }), []);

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
      const res = await api.createChat(cfg, text, files.ids, guide);
      addTurn(res.chat.id, res.turn, { chat: res.chat });
      setText((now) => (now === text ? '' : now));
      files.clear();
      setDraft(null);
      go(`/c/${res.chat.id}`);
    });

  function send() {
    if (activeId) {
      void attempt(async () => {
        const res = await api.ask(activeId, { question: text, files: files.ids, guide });
        addTurn(activeId, res.turn);
        setText((now) => (now === text ? '' : now));
        files.clear();
        setGuide(undefined);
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

  async function saveBot(id: string | undefined, patch: BotPatch) {
    const res = id ? await api.updateBot(id, patch) : await api.createBot(patch.config);
    putBot(res.bot);
    setDialog(null);
    if (!id) openBot(res.bot.id);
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
  const last = parseConfig(config) ?? parseConfig(chats[0]?.config);
  const { missing } = useMissing(user);
  const single = missing.length === 1;
  const initial: SessionConfig = single
    ? { ...DEFAULT_CONFIG, mode: 'direct', writer: missing[0] === 'anthropic' ? 'openai' : 'anthropic' }
    : DEFAULT_CONFIG;
  const suggested = dialog?.kind === 'config' && dialog.editing && last
    ? last
    : last && (!single || !chatTeam(last).includes(missing[0])) ? startFrom(last) : initial;
  const empty = !activeId;
  /** Sessione di codice con un lavoro in corso, in primo piano. */
  const coding = !!codeSession?.runningId;
  const editedBot = dialog?.kind === 'bot' && dialog.id ? bots.find((b) => b.id === dialog.id) : undefined;

  /** L'ambiente del posto in cui ci si trova, o di quello che si sta personalizzando. */
  const { look } = user;
  const place = dialog?.kind === 'look' ? dialog.area : area;
  const scene =
    place === 'code' ? (look.codeScene ?? look.scene) : ((dialog?.kind !== 'look' && bot?.scene) || look.scene);

  return (
    <div className="h-dvh overflow-hidden">
      <LookStyle look={user.look} scene={scene} />
      <Lights
        still={!user.look.motion}
        mood={running || coding ? 'live' : empty && !bot && !codeSession ? 'idle' : 'calm'} />

      {/* Barra laterale: lastra che galleggia a sinistra; su telefono sta sopra la pagina */}
      <div
        className={cx(
          'fixed inset-0 z-20 bg-black/50 transition-opacity duration-500 ease-spring md:hidden',
          !sidebar.mobile && 'pointer-events-none opacity-0',
        )}
        onClick={() => toggleSidebar(false)}
      />
      <aside
        aria-label="Sessioni"
        className={cx(
          'glass fixed inset-y-3 left-3 z-30 w-[18rem] rounded-[30px] transition-[translate,visibility] duration-600 ease-spring',
          'max-md:bg-tone/85',
          sidebar.mobile ? 'max-md:translate-x-0' : 'max-md:invisible max-md:-translate-x-[110%]',
          !sidebar.desktop && 'md:invisible md:-translate-x-[110%]',
        )}
      >
        <Sidebar
          area={area}
          onArea={(a) => go(a === 'code' ? '/code' : '/', true)}
          code={code.sessions}
          activeCodeId={activeCodeId}
          onOpenCode={(id) => go(`/code/${id}`)}
          onRenameCode={(id, title) => attempt(() => code.update(id, { title }))}
          onDeleteCode={(session) => setDialog({ kind: 'delete-code', session })}
          chats={chats}
          activeId={activeId}
          runningIds={runningIds}
          bots={bots}
          activeBotId={activeBotId}
          onOpenBot={openBot}
          onNewBot={() => setDialog({ kind: 'bot' })}
          user={user}
          onOpen={(id) => go(`/c/${id}`)}
          onNew={() => (area === 'code' ? go('/code') : newSession())}
          onRename={(id, title) => attempt(async () => replaceChat((await api.updateChat(id, { title })).chat))}
          onDelete={(c) => setDialog({ kind: 'delete', chat: c })}
          tokens={tokens}
          onTokens={openTokens}
          onSettings={openSettings}
          onLook={() => setDialog({ kind: 'look', area })}
          onCollapse={() => toggleSidebar(false)}
        />
      </aside>

      <main className={cx('relative h-full', sidebar.desktop && 'md:ml-[18.75rem]')}>
        {area === 'code' ? (
          <CodeRoom
            key={activeCodeId ?? 'nuova'}
            session={codeSession}
            tasks={activeCodeId ? code.tasks[activeCodeId] : undefined}
            sessions={code.sessions}
            user={user}
            tokens={activeCodeId && <TokensHere report={tokens} id={activeCodeId} onOpen={openTokens} />}
            blocked={codeBlocked}
            sidebarOpen={sidebar.desktop}
            onSidebar={() => toggleSidebar(true)}
            onSettings={openSettings}
            onLoad={code.load}
            onStart={async (config, prompt, files, guide) => go(`/code/${await code.start(config, prompt, files, guide)}`)}
            onSend={code.send}
            onUpdate={code.update}
            onPull={code.pull}
          />
        ) : bot ? (
          <BotRoom
            key={bot.id}
            bot={bot}
            entries={threads[bot.id]}
            user={user}
            sidebarOpen={sidebar.desktop}
            onSidebar={() => toggleSidebar(true)}
            onEdit={() => setDialog({ kind: 'bot', id: bot.id })}
            onSettings={openSettings}
            tokens={<TokensHere report={tokens} id={bot.id} onOpen={openTokens} />}
            onLoad={loadBot}
            onThread={applyBot}
          />
        ) : (
          <>
            <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-2 p-3 *:pointer-events-auto">
              <IconButton
                label="Apri la barra laterale"
                className={cx('glass size-12 animate-pop', sidebar.desktop && 'md:hidden')}
                onClick={() => toggleSidebar(true)}
              >
                <PanelLeftOpen size={18} />
              </IconButton>
              {config ? (
                <ConfigSummary config={config} onClick={editConfig} />
              ) : (
                !activeId && (
                  <Button variant="ghost" className="glass min-h-12" data-slide onClick={newSession}>
                    <SlidersHorizontal size={16} /> Configura la sessione
                  </Button>
                )
              )}
              {user.demo && (
                <button
                  type="button"
                  onClick={openSettings}
                  title="Le risposte sono simulate. Apri le impostazioni per collegare le chiavi."
                  className="press glass ml-auto min-h-12 shrink-0 rounded-full px-5 text-[15px] font-medium text-muted hover:text-text max-sm:px-4"
                >
                  Demo<span className="hidden sm:inline"> · risposte simulate</span>
                </button>
              )}
            </header>

            <div
              ref={scroller}
              data-scroller
              onScroll={onScroll}
              className="edge-fade h-full scroll-pt-24 scroll-pb-(--dock) overflow-y-auto"
            >
              {empty ? (
                <Welcome onExample={setText} />
              ) : loaded ? (
                <div data-slide className="mx-auto max-w-4xl space-y-14 px-4 pt-24 pb-[calc(var(--dock)+1.5rem)] sm:px-6">
                  {list.map((t, i) => (
                    <TurnView
                      key={t.id}
                      turn={t}
                      isLast={i === list.length - 1}
                      showMetrics={user.showMetrics}
                      onRetry={retry}
                      onSettings={openSettings}
                      onConfig={editConfig}
                      onInspect={stopFollowing}
                    />
                  ))}
                  {activeId && <TokensHere report={tokens} id={activeId} onOpen={openTokens} />}
                </div>
              ) : (
                <div className="grid h-full place-items-center" role="status" aria-label="Caricamento della sessione">
                  <Logo size={32} working />
                </div>
              )}
            </div>

            <div
              ref={dock}
              data-slide
              className="absolute inset-x-0 bottom-0 z-10 mx-auto w-full max-w-4xl px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
            >
              {error && (
                <div
                  role="alert"
                  className="glass mb-2 flex animate-rise items-center gap-3 rounded-[26px] py-1.5 pr-1.5 pl-5 text-[15px] ring-1 ring-danger/45"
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
                files={files}
                focusKey={`${activeId}${draft ? 1 : 0}`}
                guide={(config ?? suggested).mode === 'split' ? { on: needsGuide(text, files.items.length, (list ?? []).filter((t) => t.demo === user.demo), guide), set: setGuide, worker: 'ChatGPT' } : undefined}
              />
            </div>
          </>
        )}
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
      {dialog?.kind === 'tokens' && tokens && <TokenDialog report={tokens} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'look' && (
        <LookDialog
          look={look}
          area={dialog.area}
          error={lookError}
          onArea={(a) => setDialog({ kind: 'look', area: a })}
          onChange={changeLook}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'bot' && (!dialog.id || editedBot) && (
        <BotDialog
          bot={editedBot}
          user={user}
          onSave={(patch) => saveBot(dialog.id, patch)}
          onDelete={() => editedBot && setDialog({ kind: 'delete-bot', bot: editedBot })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete-bot' && (
        <Dialog
          title={`Eliminare ${dialog.bot.name}?`}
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
                  const { id } = dialog.bot;
                  setDialog(null);
                  void attempt(async () => {
                    await removeBot(id);
                    if (id === activeBotId) go('/');
                  });
                }}
              >
                Elimina
              </Button>
            </>
          }
        >
          <p className="text-muted">Messaggi, appunti e promemoria verranno eliminati. Non si può annullare.</p>
        </Dialog>
      )}
      {dialog?.kind === 'delete-code' && (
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
                  const { id } = dialog.session;
                  setDialog(null);
                  void attempt(async () => {
                    await code.remove(id);
                    if (id === activeCodeId) go('/code');
                  });
                }}
              >
                Elimina
              </Button>
            </>
          }
        >
          <p className="text-muted">
            “{dialog.session.title}” verrà eliminata e l’eventuale lavoro in corso interrotto. I file della cartella
            restano come sono adesso.
          </p>
        </Dialog>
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
      data-slide
      className="press glass flex min-h-12 min-w-0 flex-wrap items-center gap-x-5 gap-y-0.5 rounded-[24px] px-5 py-1.5 text-left text-[15px] max-sm:px-4 max-sm:text-sm"
    >
      {chatTeam(config).includes('openai') && entry('openai', config.openaiModel, EFFORT_LABEL[config.openaiEffort])}
      {chatTeam(config).includes('anthropic') && entry('anthropic', config.anthropicModel, EFFORT_LABEL[config.anthropicEffort])}
      <span className="flex items-center gap-2 text-muted max-lg:hidden">
        {MODES.find((m) => m.id === config.mode)?.label}
      </span>
      <SlidersHorizontal size={15} className="text-faint max-sm:hidden" aria-label="Modifica" />
    </button>
  );
}

function Welcome({ onExample }: { onExample: (t: string) => void }) {
  return (
    <div
      data-slide
      className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-5 pt-24 pb-[calc(var(--dock)+1rem)]"
    >
      <Logo size={56} animate />
      <h1 className="mt-6 text-[2rem] leading-[1.1] font-semibold tracking-[-0.032em] text-balance sm:text-[2.75rem]">
        Quale problema mettiamo sul tavolo?
      </h1>
      <p className="mt-4 max-w-prose text-lg leading-relaxed text-muted">
        Scegli Risposta diretta per usare un solo modello oppure fai collaborare Claude e ChatGPT.
      </p>
      <h2 className="mt-10 mb-2.5 px-5 text-[15px] font-medium text-muted">Esempi</h2>
      <ul className="pane divide-y divide-line overflow-hidden rounded-[26px]">
        {EXAMPLES.map((q) => (
          <li key={q}>
            <button
              type="button"
              onClick={() => onExample(q)}
              className="press w-full px-5 py-3.5 text-left leading-snug"
            >
              {q}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
