'use client';

import { FileDiff, PanelLeftOpen, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, errorText } from '@/lib/api';
import { ACCESS, AGENT_NAME, crewName, folderName, type Ask, type CodeConfig, type CodeSessionSummary, type CodeTask } from '@/lib/code';
import { needsGuide } from '@/lib/task';
import type { User } from '@/lib/types';
import { CodeHome, CodeSetup, suggestCode } from './CodeSetup';
import { CodeTaskView } from './CodeTaskView';
import { Composer } from './Composer';
import { Diff } from './Diff';
import { Button, cx, Dialog, ErrorText, IconButton, Logo, Mark } from './ui';
import { useAttachments } from './useAttachments';
import { useFollow } from './useFollow';

/** Modalità Code: scelta iniziale oppure una sessione aperta. */
export function CodeRoom({
  session,
  tasks,
  sessions,
  user,
  tokens,
  blocked,
  sidebarOpen,
  onSidebar,
  onSettings,
  onLoad,
  onStart,
  onSend,
  onUpdate,
  onPull,
}: {
  /** Assente nella pagina iniziale. */
  session: CodeSessionSummary | undefined;
  tasks: CodeTask[] | undefined;
  sessions: CodeSessionSummary[];
  user: User;
  /** Riga con i token della sessione. */
  tokens: ReactNode;
  /** Perché la modalità non è disponibile. */
  blocked: string | null;
  sidebarOpen: boolean;
  onSidebar: () => void;
  onSettings: () => void;
  onLoad: (id: string) => Promise<void>;
  onStart: (config: CodeConfig, prompt: string, files: string[], guide?: boolean) => Promise<void>;
  onSend: (id: string, prompt: string, files: string[], guide?: boolean) => Promise<unknown>;
  onUpdate: (id: string, patch: { config: CodeConfig }) => Promise<void>;
  /** Apre la richiesta di modifica su GitHub. */
  onPull: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const files = useAttachments();
  /** Se Claude decide prima come procedere. Vuoto finché l'utente non sceglie: vale per una richiesta sola. */
  const [guide, setGuide] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [config, setConfig] = useState(() => suggestCode(user, sessions[0]?.config));
  const [dialog, setDialog] = useState<'config' | 'changes' | null>(null);

  const id = session?.id ?? null;
  const loaded = !!tasks;
  const running = tasks?.find((t) => t.status === 'running');
  const { scroller, dock, onScroll, stopFollowing } = useFollow(id, tasks?.length, loaded);

  useEffect(() => {
    if (id && !loaded) onLoad(id).catch((e) => setError(errorText(e)));
  }, [id, loaded, onLoad]);

  const attempt = useCallback(async (fn: () => Promise<unknown>) => {
    setError('');
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) window.location.assign('/');
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  function send() {
    if (!session && !config.folder) return setError(`Prima scegli ${config.cloud ? 'il repository' : 'la cartella'} su cui lavorare.`);
    void attempt(() => (session ? onSend(session.id, text, files.ids, guide) : onStart(config, text, files.ids, guide))).then((ok) => {
      if (!ok) return;
      setText((now) => (now === text ? '' : now)); // nel frattempo si può aver scritto altro
      files.clear();
      setGuide(undefined);
    });
  }
  const answer = useCallback(
    (taskId: string, ask: Ask, a: { allow: boolean; always?: boolean; auto?: boolean }) =>
      void attempt(async () => {
        await api.answerCode(taskId, ask.id, a);
        // “Non chiedere più” vale anche per le prossime richieste della sessione.
        if (a.auto && session) await onUpdate(session.id, { config: { ...session.config, access: 'auto' } });
      }),
    [attempt, onUpdate, session],
  );
  const retry = useCallback(
    (t: CodeTask) => {
      if (t.demo !== user.demo) return setError('La modalità è cambiata. Invia una nuova richiesta.');
      if (id) void attempt(() => onSend(id, t.prompt, (t.attachments ?? []).map((a) => a.id), t.guide));
    },
    [attempt, id, onSend, user.demo],
  );
  const pull = useCallback(() => id && void attempt(() => onPull(id)), [attempt, id, onPull]);
  const showChanges = useCallback(() => setDialog('changes'), []);
  const editConfig = useCallback(() => setDialog('config'), []);

  return (
    <>
      <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-2 p-3 *:pointer-events-auto">
        <IconButton
          label="Apri la barra laterale"
          className={cx('glass size-12 animate-pop', sidebarOpen && 'md:hidden')}
          onClick={onSidebar}
        >
          <PanelLeftOpen size={18} />
        </IconButton>
        {session && (
          <button
            type="button"
            onClick={editConfig}
            title={session.config.cloud ? 'Vedi o modifica le opzioni' : 'Vedi o modifica permessi e modello'}
            data-slide
            className="press glass flex min-h-12 min-w-0 items-center gap-3 rounded-[24px] py-1.5 pr-5 pl-4 text-left"
          >
            {session.config.partner ? (
              <Logo size={22} working={!!running} />
            ) : (
              <Mark provider={session.config.provider} size={22} working={!!running} />
            )}
            <span className="min-w-0">
              <span className="block truncate leading-tight font-medium">{folderName(session.config.folder)}</span>
              <span className="block truncate text-[13px] text-muted">
                {crewName(session.config)},{' '}
                {session.config.cloud ? 'nel cloud' : ACCESS.find((a) => a.id === session.config.access)?.label.toLowerCase()}
              </span>
            </span>
            <SlidersHorizontal size={15} className="ml-1 shrink-0 text-faint" aria-label="Modifica" />
          </button>
        )}
        <span className="ml-auto flex gap-2">
          {session && (
            <IconButton label="Vedi le modifiche" className="glass size-12" onClick={() => setDialog('changes')}>
              <FileDiff size={18} />
            </IconButton>
          )}
          {user.demo && (
            <button
              type="button"
              onClick={onSettings}
              title="Il lavoro è simulato. Apri le impostazioni per collegare le chiavi."
              className="press glass min-h-12 shrink-0 rounded-full px-5 text-[15px] font-medium text-muted hover:text-text max-sm:px-4"
            >
              Demo
            </button>
          )}
        </span>
      </header>

      <div
        ref={scroller}
        data-scroller
        onScroll={onScroll}
        className="edge-fade h-full scroll-pt-24 scroll-pb-(--dock) overflow-y-auto"
      >
        {!session ? (
          <CodeHome
            config={config}
            onChange={(c) => {
              setConfig(c);
              setError('');
            }}
            recent={[...new Set(sessions.filter((s) => !s.config.cloud).map((s) => s.config.folder))]}
            envs={Object.fromEntries(sessions.toReversed().flatMap((s) => (s.config.cloud?.env ? [[s.config.folder, s.config.cloud.env]] : [])))}
            onSettings={onSettings}
            user={user}
            blocked={blocked}
          />
        ) : loaded ? (
          <div data-slide className="mx-auto max-w-3xl space-y-12 px-4 pt-24 pb-[calc(var(--dock)+1.5rem)] sm:px-6">
            {tasks.map((t, i) => (
              <CodeTaskView
                key={t.id}
                task={t}
                isLast={i === tasks.length - 1}
                showMetrics={user.showMetrics}
                onAnswer={answer}
                onRetry={retry}
                onSettings={onSettings}
                onConfig={editConfig}
                onInspect={stopFollowing}
                onChanges={showChanges}
                onPull={pull}
                busy={busy}
              />
            ))}
            {tokens}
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
        className="absolute inset-x-0 bottom-0 z-10 mx-auto w-full max-w-3xl px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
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
        {!blocked && (
          <Composer
            value={text}
            onChange={setText}
            onSend={send}
            onStop={() => running && void attempt(() => api.stopCode(running.id))}
            running={!!running}
            busy={busy || (!!session && !loaded)}
            files={files}
            attach={!(session?.config ?? config).cloud}
            focusKey={id ?? 'nuova'}
            guide={(session?.config ?? config).partner ? { on: needsGuide(text, files.items.length, (tasks ?? []).filter((t) => t.demo === user.demo), guide), set: setGuide, worker: AGENT_NAME.openai } : undefined}
            label="Richiesta"
            placeholder={session ? 'Chiedi altro' : config.partner ? 'Cosa devono fare Claude e Codex?' : `Cosa deve fare ${AGENT_NAME[config.provider]}?`}
            stopLabel="Interrompi il lavoro"
            hint="Possono sbagliare: controlla le modifiche prima di usarle."
          />
        )}
      </div>

      {dialog === 'config' && session && (
        <SessionDialog session={session} user={user} running={!!running} onSave={onUpdate} onSettings={onSettings} onClose={() => setDialog(null)} />
      )}
      {dialog === 'changes' && session && <ChangesDialog id={session.id} base={session.config.cloud?.base} onClose={() => setDialog(null)} />}
    </>
  );
}

function SessionDialog({
  session,
  user,
  running,
  onSave,
  onSettings,
  onClose,
}: {
  session: CodeSessionSummary;
  user: User;
  running: boolean;
  onSave: (id: string, patch: { config: CodeConfig }) => Promise<void>;
  onSettings: () => void;
  onClose: () => void;
}) {
  const [config, setConfig] = useState(session.config);
  const [error, setError] = useState('');
  return (
    <Dialog
      title={session.config.cloud ? 'Opzioni' : 'Permessi e modello'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="primary" onClick={() => onSave(session.id, { config }).then(onClose, (e) => setError(errorText(e)))}>
            Salva modifiche
          </Button>
        </>
      }
    >
      <p className="mb-5 text-[15px] [overflow-wrap:anywhere] text-muted">
        {crewName(session.config)} in {session.config.folder}.{' '}
        {running ? 'Le modifiche valgono dalla prossima richiesta. ' : ''}Per cambiare {session.config.partner ? 'agenti' : 'agente'} o{' '}
        {session.config.cloud ? 'progetto' : 'cartella'} apri una nuova sessione.
      </p>
      <CodeSetup value={config} onChange={setConfig} user={user} onSettings={onSettings} fixed />
      <ErrorText>{error}</ErrorText>
    </Dialog>
  );
}

function ChangesDialog({ id, base, onClose }: { id: string; /** Nel cloud: il ramo di partenza. */ base?: string; onClose: () => void }) {
  const [diff, setDiff] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    api.codeChanges(id).then(
      (r) => setDiff(r.diff),
      (e) => setError(errorText(e)),
    );
  }, [id]);
  return (
    <Dialog title={base ? 'Modifiche nel cloud' : 'Modifiche nella cartella'} width="max-w-4xl" onClose={onClose}>
      <ErrorText>{error}</ErrorText>
      {!error && diff === undefined && <p className="text-muted">Caricamento…</p>}
      {diff === null && (
        <p className="text-muted">
          Questa cartella non usa Git, quindi non c’è un prima e dopo da confrontare. Trovi i singoli interventi nella
          conversazione.
        </p>
      )}
      {diff === '' && (
        <p className="text-muted">{base ? `Ancora nessuna modifica rispetto a ${base}.` : 'Nessuna modifica rispetto all’ultimo salvataggio in Git.'}</p>
      )}
      {diff && (
        <>
          <p className="mb-3 text-[15px] text-muted">
            {base
              ? `Tutto il lavoro di questa sessione rispetto a ${base}. Il progetto cambia solo quando accetti la richiesta di modifica.`
              : 'Tutto ciò che è cambiato dall’ultimo salvataggio in Git, comprese le modifiche fatte da te.'}
          </p>
          <Diff text={diff} className="rounded-[18px] bg-black/35" />
        </>
      )}
    </Dialog>
  );
}
