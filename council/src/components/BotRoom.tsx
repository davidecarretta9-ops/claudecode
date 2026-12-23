'use client';

import { AlertTriangle, Bell, ChevronDown, Info, PanelLeftOpen, Play, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, errorText } from '@/lib/api';
import { limitReached, whenLabel, type BotEntry, type BotStep, type BotSummary } from '@/lib/bots';
import { PROVIDER_NAME } from '@/lib/catalog';
import { formatCost } from '@/lib/format';
import type { Purpose } from '@/lib/tokens';
import type { User } from '@/lib/types';
import { Attachments } from './Attachments';
import { BotFace } from './BotFace';
import { Composer } from './Composer';
import { Markdown } from './Markdown';
import { SpentLine, SpentSummary } from './Spent';
import { Clamp, Happened, Message } from './Talk';
import { Button, cx, IconButton, Logo } from './ui';
import { useAttachments } from './useAttachments';
import { useFollow } from './useFollow';

/**
 * Cosa farà il bot, in una frase. Le date usano il fuso del browser: solo dopo il caricamento.
 * `free`: demo o abbonamenti, dove il limite di spesa non conta.
 */
export function botStatus(bot: BotSummary, free: boolean): string {
  if (bot.doing) return bot.doing;
  if (bot.problem) return 'Fermo, serve il tuo intervento';
  if (!bot.active) return 'In pausa';
  if (!free && limitReached(bot)) return 'Limite di spesa raggiunto';
  const reminder = bot.reminders[0]?.at;
  if (reminder && (bot.nextCheckAt === null || reminder < bot.nextCheckAt)) return `Promemoria ${whenLabel(reminder)}`;
  return bot.nextCheckAt === null ? 'Risponde quando gli scrivi' : `Controlla ${whenLabel(bot.nextCheckAt)}`;
}

/** La chat con un bot: una sola conversazione, che continua nel tempo. */
export function BotRoom({
  bot,
  entries,
  user,
  tokens,
  sidebarOpen,
  onSidebar,
  onEdit,
  onSettings,
  onLoad,
  onThread,
}: {
  bot: BotSummary;
  entries: BotEntry[] | undefined;
  user: User;
  /** Riga con i token del bot. */
  tokens: ReactNode;
  sidebarOpen: boolean;
  onSidebar: () => void;
  onEdit: () => void;
  onSettings: () => void;
  onLoad: (id: string) => Promise<void>;
  onThread: (t: { bot: BotSummary; entries: BotEntry[] }) => void;
}) {
  const [text, setText] = useState('');
  const files = useAttachments();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const { scroller, dock, onScroll, stopFollowing } = useFollow(bot.id, entries?.length, !!entries);

  useEffect(() => {
    onLoad(bot.id).catch((e) => setError(errorText(e)));
  }, [bot.id, onLoad]);

  async function attempt(fn: () => Promise<void>) {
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
  }
  const act = (action: 'check' | 'retry' | 'stop') => attempt(async () => onThread(await api.botAction(bot.id, action)));
  const send = () =>
    attempt(async () => {
      onThread(await api.tellBot(bot.id, text, files.ids));
      setText((now) => (now === text ? '' : now)); // nel frattempo si può aver scritto altro
      files.clear();
    });

  const working = !!bot.doing;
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
        <button
          type="button"
          onClick={onEdit}
          title="Modifica bot"
          data-slide
          className="press glass flex min-h-12 min-w-0 items-center gap-3 rounded-[24px] py-1.5 pr-5 pl-3 text-left"
        >
          <BotFace bot={bot} working={working} asleep={!bot.active} />
          <span className="min-w-0">
            <span className="block truncate leading-tight font-medium">{bot.name}</span>
            <span className={cx('block truncate text-[13px]', bot.problem ? 'text-danger' : 'text-muted')} aria-live="polite">
              {mounted ? botStatus(bot, user.demo || user.source === 'plan') : '\u00a0'}
            </span>
          </span>
          <SlidersHorizontal size={15} className="ml-1 shrink-0 text-faint" aria-label="Modifica bot" />
        </button>
        <span className="ml-auto flex gap-2">
          {bot.active ? (
            <IconButton
              label="Controlla adesso"
              className="glass size-12"
              disabled={working || busy}
              onClick={() => act('check')}
            >
              <RefreshCw size={17} />
            </IconButton>
          ) : (
            <Button
              className="glass min-h-12"
              disabled={busy}
              onClick={() =>
                attempt(async () => {
                  await api.updateBot(bot.id, { active: true });
                  await onLoad(bot.id);
                })
              }
            >
              <Play size={16} /> Riattiva
            </Button>
          )}
          {user.demo && (
            <button
              type="button"
              onClick={onSettings}
              title="Le risposte sono simulate. Apri le impostazioni per collegare le chiavi."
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
        {entries ? (
          <div data-slide className="mx-auto max-w-3xl px-4 pt-24 pb-[calc(var(--dock)+1.5rem)] sm:px-6">
            <NotifyHint name={bot.name} />
            <ol className="space-y-7">
              {group(entries).map((g) =>
                'quiet' in g ? (
                  <QuietRow key={g.quiet[0].id} entries={g.quiet} onOpen={stopFollowing} />
                ) : (
                  <Row
                    key={g.entry.id}
                    entry={g.entry}
                    bot={bot}
                    showMetrics={user.showMetrics}
                    onOpen={stopFollowing}
                    isLast={g.entry === entries.at(-1)}
                    onRetry={() => act('retry')}
                    onSettings={onSettings}
                    onEdit={onEdit}
                  />
                ),
              )}
            </ol>
            <div className="mt-7 empty:hidden">{tokens}</div>
          </div>
        ) : (
          <div className="grid h-full place-items-center" role="status" aria-label="Caricamento della chat">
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
        <Composer
          value={text}
          onChange={setText}
          onSend={send}
          onStop={() => act('stop')}
          // Mentre lavora si può comunque scrivere: il pulsante di stop compare solo a campo vuoto.
          running={working && !text.trim() && !files.items.length}
          busy={busy || !entries}
          files={files}
          focusKey={bot.id}
          label={`Messaggio per ${bot.name}`}
          placeholder={`Scrivi a ${bot.name}`}
          stopLabel="Interrompi il lavoro"
          hint="Può sbagliare: verifica le informazioni importanti. Lavora solo mentre il server di Council è acceso."
        />
      </div>
    </>
  );
}

type Group = { entry: BotEntry } | { quiet: BotEntry[] };

/** I controlli senza novità di fila diventano una riga sola. */
function group(entries: BotEntry[]): Group[] {
  const out: Group[] = [];
  for (const entry of entries) {
    const last = out.at(-1);
    if (!entry.quiet) out.push({ entry });
    else if (last && 'quiet' in last) last.quiet.push(entry);
    else out.push({ quiet: [entry] });
  }
  return out;
}

function QuietRow({ entries, onOpen }: { entries: BotEntry[]; onOpen: () => void }) {
  const last = entries.at(-1)!;
  return (
    <li>
      <details className="group text-[15px] text-muted" onToggle={(e) => e.currentTarget.open && onOpen()}>
        <summary className="press mx-auto w-fit cursor-pointer list-none rounded-full px-4 py-1.5 text-center [&::-webkit-details-marker]:hidden">
          {entries.length === 1 ? 'Controllo senza novità' : `${entries.length} controlli senza novità`},{' '}
          {entries.length > 1 && 'ultimo '}
          {whenLabel(last.createdAt)}
        </summary>
        <ul className="pane mt-2 divide-y divide-line rounded-[22px] px-5">
          {entries.map((e) => (
            <li key={e.id} className="py-2.5">
              <span className="block text-sm text-faint">{whenLabel(e.createdAt)}</span>
              {e.text}
              {e.notice && <span className="mt-0.5 block text-sm">{e.notice}</span>}
              <Searches list={e.searches} />
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

const KIND_LABEL = { intro: '', reply: '', check: 'Controllo', reminder: 'Promemoria' };

function Row({
  entry: e,
  bot,
  showMetrics,
  onOpen,
  isLast,
  onRetry,
  onSettings,
  onEdit,
}: {
  entry: BotEntry;
  bot: BotSummary;
  showMetrics: boolean;
  /** L'utente apre un riquadro per leggere: la pagina smette di seguire il fondo. */
  onOpen: () => void;
  isLast: boolean;
  onRetry: () => void;
  onSettings: () => void;
  onEdit: () => void;
}) {
  if (e.kind === 'user') {
    return (
      <li className="space-y-2.5">
        {e.attachments && <Attachments list={e.attachments} />}
        {e.text && (
          <p className="pane ml-auto w-fit max-w-[85%] rounded-[24px] rounded-br-lg px-5 py-3 text-[17px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {e.text}
          </p>
        )}
      </li>
    );
  }
  const running = e.status === 'running';
  return (
    <li className="flex animate-rise gap-3 sm:gap-4">
      <BotFace bot={bot} size={34} working={running} asleep={!running && !!e.error} />
      <div className="min-w-0 flex-1 pt-1">
        {running ? (
          <p className="flex items-center gap-2 py-0.5 text-muted">
            {bot.doing?.startsWith('Cerca “') && <Search size={16} className="shrink-0" />}
            <span className="animate-think truncate">{bot.doing ?? 'Ci pensa'}</span>
          </p>
        ) : e.error ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <p className="flex min-w-52 flex-1 items-start gap-2.5 py-0.5">
              <AlertTriangle
                size={18}
                className={cx('mt-0.5 shrink-0', e.status === 'stopped' ? 'text-muted' : 'text-danger')}
              />
              <span>
                {e.error.message} {e.notice}
              </span>
            </p>
            {isLast && (
              <span className="flex flex-wrap gap-2">
                {['invalid_key', 'missing_key', 'forbidden'].includes(e.error.code) && (
                  <Button onClick={onSettings}>Apri impostazioni</Button>
                )}
                {e.error.code === 'model_unavailable' && <Button onClick={onEdit}>Cambia modello</Button>}
                {e.kind !== 'reminder' && <Button onClick={onRetry}>Riprova</Button>}
              </span>
            )}
          </div>
        ) : (
          <>
            <Markdown text={e.text} className="text-[17px]" />
            {e.reminders?.map((r) => (
              <p key={r.id} className="mt-3 flex items-start gap-2 text-[15px] text-muted">
                <Bell size={16} className="mt-0.5 shrink-0" /> {whenLabel(r.at)}: {r.text}
              </p>
            ))}
            {e.notice && (
              <p className="mt-3 flex items-start gap-2 text-[15px] text-muted">
                <Info size={16} className="mt-0.5 shrink-0" /> {e.notice}
              </p>
            )}
            {e.sources.length > 0 && (
              <ul aria-label="Fonti" className="mt-3 flex flex-wrap gap-2">
                {e.sources.map((s) => (
                  <li key={s.url} className="max-w-full">
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      title={s.title}
                      className="press chip block max-w-64 truncate rounded-full px-3.5 py-1.5 text-sm"
                    >
                      {siteOf(s.url)}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {e.steps && e.steps.length > 1 && <Steps steps={e.steps} showMetrics={showMetrics} onOpen={onOpen} />}
          </>
        )}
        {!running && (
          <p className="mt-2.5 flex flex-wrap gap-x-3 text-sm text-faint">
            <span>
              {KIND_LABEL[e.kind] && `${KIND_LABEL[e.kind]}, `}
              {whenLabel(e.createdAt)}
            </span>
            {showMetrics && e.usage && <span>{e.demo ? 'demo, nessun costo' : e.plan ? 'con l’abbonamento' : `circa ${formatCost(e.cost ?? 0)}`}</span>}
          </p>
        )}
      </div>
    </li>
  );
}

/** Cosa ha detto ognuno dei due prima della risposta finale. */
function Steps({ steps, showMetrics, onOpen }: { steps: BotStep[]; showMetrics: boolean; onOpen: () => void }) {
  const review = steps.find((s) => s.kind === 'review');
  const fixed = steps.some((s) => s.kind === 'fix' && !s.failed);
  const joins = steps.some((s) => s.kind === 'part');
  const purposeOf = ({ kind }: BotStep): Purpose => (kind === 'split' || kind === 'agree' || kind === 'review' ? 'talk' : kind === 'final' && joins ? 'join' : 'work');
  const spent = (s: BotStep) => showMetrics && s.usage && <SpentLine usage={s.usage} />;
  const outcome = !review || review.failed ? '' : review.agrees ? 'risposta controllata' : fixed ? 'risposta corretta' : 'restano osservazioni';
  return (
    <details className="group pane mt-4 overflow-hidden rounded-[20px]" onToggle={(e) => e.currentTarget.open && onOpen()}>
      <summary className="press flex min-h-11 cursor-pointer list-none items-center gap-2.5 rounded-[20px] px-4 py-2 text-[15px] [&::-webkit-details-marker]:hidden">
        <Logo size={16} />
        <span className="min-w-0 flex-1">
          ChatGPT e Claude insieme{outcome && <span className="text-muted">, {outcome}</span>}
        </span>
        <ChevronDown size={16} className="shrink-0 text-faint transition-[rotate] duration-300 group-open:rotate-180" />
      </summary>
      <ol className="space-y-4 border-t border-line px-3 py-4 sm:px-4">
        {steps.map((s, i) =>
          s.text ? (
            <Message
              key={i}
              provider={s.provider}
              name={PROVIDER_NAME[s.provider]}
              about={ABOUT[s.kind]}
              spent={spent(s)}
              verdict={s.kind === 'agree' ? { agrees: !!s.agrees, text: s.agrees ? 'Il piano va bene' : 'Ha cambiato il piano' } : s.kind === 'review' ? { agrees: !!s.agrees, text: s.agrees ? 'La risposta va bene' : 'C’è da correggere' } : undefined}
            >
              <Clamp running={false} onOpen={onOpen}>
                <Markdown text={s.text} />
              </Clamp>
            </Message>
          ) : (
            <Happened key={i} provider={s.provider} spent={spent(s)}>
              {PROVIDER_NAME[s.provider]} {happened(s, joins)}
            </Happened>
          ),
        )}
      </ol>
      {showMetrics && <SpentSummary steps={steps.map((s) => ({ ...s, purpose: purposeOf(s) }))} />}
    </details>
  );
}

const ABOUT: Record<BotStep['kind'], string> = {
  scout: '',
  split: 'dice come procedere',
  agree: 'valuta il piano',
  part: 'fa la sua parte',
  draft: 'propone una risposta',
  final: 'scrive la risposta',
  review: 'controlla',
  fix: 'corregge',
};

function happened(s: BotStep, joins: boolean): string {
  if (s.kind === 'split') return 'non è riuscito a dare indicazioni';
  if (s.kind === 'draft') return 'ha preparato la risposta';
  if (s.kind === 'part') return 'non è riuscito a fare la sua parte';
  if (s.kind === 'final') return joins ? 'ha unito le due parti nella risposta' : 'ha scritto la risposta';
  if (s.kind === 'fix') return s.failed ? 'non è riuscito a correggere' : 'ha corretto la risposta';
  return s.failed ? 'non è riuscito a controllare' : s.agrees ? 'ha controllato: va bene' : 'ha controllato: c’è da correggere';
}

function Searches({ list }: { list: string[] }) {
  return list.length ? <span className="mt-0.5 block text-sm">Ha cercato: {list.join(', ')}</span> : null;
}

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** Il browser chiede il permesso solo dopo un clic: qui si spiega a cosa serve. */
function NotifyHint({ name }: { name: string }) {
  const [ask, setAsk] = useState(false);
  useEffect(() => setAsk(typeof Notification !== 'undefined' && Notification.permission === 'default'), []);
  if (!ask) return null;
  return (
    <div className="pane mb-8 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[24px] py-2.5 pr-2.5 pl-5">
      <p className="min-w-52 flex-1 text-[15px] text-muted">
        Vuoi un avviso quando {name} ti scrive? Arriva se Council è aperto in un’altra scheda o finestra.
      </p>
      <Button onClick={async () => setAsk((await Notification.requestPermission()) === 'default')}>
        <Bell size={16} /> Attiva notifiche
      </Button>
    </div>
  );
}
