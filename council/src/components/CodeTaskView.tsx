'use client';

import { AlertTriangle, Check, ChevronDown, Circle, ExternalLink, Eye, FilePen, GitPullRequest, Info, ShieldQuestion, Terminal } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import { AGENT_NAME, countLines, soloConfig, type Ask, type CodeItem, type CodeResult, type CodeStep, type CodeTask, type FileChange } from '@/lib/code';
import { effortText, modelName, otherProvider } from '@/lib/catalog';
import { formatCost, formatDuration } from '@/lib/format';
import { isShared, partsOf, withoutSplit } from '@/lib/split';
import type { Purpose } from '@/lib/tokens';
import type { ErrorCode } from '@/lib/types';
import { Attachments } from './Attachments';
import { Diff } from './Diff';
import { Markdown } from './Markdown';
import { PartList } from './PartList';
import { SpentLine, SpentSummary } from './Spent';
import { Clamp, Message, Table, useNow } from './Talk';
import { Button, buttonClass, cx, Mark } from './ui';

const KEY_ERRORS: ErrorCode[] = ['invalid_key', 'missing_key', 'forbidden'];

export const CodeTaskView = memo(function CodeTaskView({
  task,
  isLast,
  showMetrics,
  onAnswer,
  onRetry,
  onSettings,
  onConfig,
  onInspect,
  onChanges,
  onPull,
  busy,
}: {
  task: CodeTask;
  isLast: boolean;
  showMetrics: boolean;
  onAnswer: (taskId: string, ask: Ask, answer: { allow: boolean; always?: boolean; auto?: boolean }) => void;
  onRetry: (task: CodeTask) => void;
  onSettings: () => void;
  onConfig: () => void;
  /** L'utente apre un riquadro per leggere: la pagina smette di seguire il fondo. */
  onInspect: () => void;
  onChanges: () => void;
  onPull: () => void;
  busy: boolean;
}) {
  const running = task.status === 'running';
  /** I lavori nel cloud usano sempre gli abbonamenti, anche quelli fatti prima che si potesse scegliere. */
  const onPlan = !task.demo && !!(task.plan || task.config.cloud);
  const { provider } = task.config;
  const together = !!task.config.partner && !!task.steps?.length;
  const brief = together ? undefined : task.steps?.find((s) => s.kind === 'brief');
  const items = brief ? task.items.filter((i) => i.step !== brief.id) : task.items;
  const preparing = brief?.status === 'running';
  const thinking = running && !task.ask && !together && !preparing && isThinking(items);
  return (
    <article className="space-y-4">
      <div className="space-y-2.5">
        {task.attachments && <Attachments list={task.attachments} />}
        {task.prompt && (
          <p className="pane ml-auto w-fit max-w-[85%] rounded-[24px] rounded-br-lg px-5 py-3 text-[17px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {task.prompt}
          </p>
        )}
      </div>

      {brief && <Brief step={brief} items={task.items.filter((i) => i.step === brief.id)} onOpen={onInspect} />}
      {together ? <Together task={task} steps={task.steps!} showMetrics={showMetrics} onOpen={onInspect} /> : <Items items={items} onOpen={onInspect} />}

      {task.ask && (
        <AskBox key={task.ask.id} ask={task.ask} name={AGENT_NAME[task.ask.by ?? provider]} onAnswer={(a) => onAnswer(task.id, task.ask!, a)} />
      )}

      {thinking && (
        <p className="flex items-center gap-2.5 px-1 text-muted" role="status">
          <Mark provider={provider} size={16} working />
          <span className="animate-think">{items.length || brief ? 'Lavora' : `${AGENT_NAME[provider]} si prepara`}</span>
        </p>
      )}

      {task.notices.map((n) => (
        <p key={n} className="flex items-start gap-2 px-1 text-[15px] text-muted">
          <Info size={16} className="mt-0.5 shrink-0" /> {n}
        </p>
      ))}

      {task.result && !running && <Result result={task.result} base={task.config.cloud?.base ?? ''} isLast={isLast} busy={busy} onChanges={onChanges} onPull={onPull} />}

      {task.error && (
        <div
          role="alert"
          className={cx(
            'pane flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[26px] py-3 pr-3 pl-5',
            task.status === 'error' && 'ring-1 ring-danger/45',
          )}
        >
          <p className="flex min-w-52 flex-1 items-start gap-2.5 [overflow-wrap:anywhere]">
            <AlertTriangle size={18} className={cx('mt-0.5 shrink-0', task.status === 'error' ? 'text-danger' : 'text-muted')} />
            <span className="min-w-0">{task.error.message}</span>
          </p>
          {isLast && (
            <span className="flex flex-wrap gap-2">
              {KEY_ERRORS.includes(task.error.code) && <Button onClick={onSettings}>Apri impostazioni</Button>}
              {task.error.code === 'model_unavailable' && <Button onClick={onConfig}>Cambia modello</Button>}
              <Button onClick={() => onRetry(task)}>Riprova</Button>
            </span>
          )}
        </div>
      )}

      {!running && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-sm text-faint">
          {(task.config.partner ? [provider, otherProvider(provider)].filter((p) => !task.steps?.length || task.steps.some((s) => s.provider === p)) : [provider]).map((p) => {
            const { model, effort } = soloConfig(task.config, p);
            return (
              <span key={p} className="flex items-center gap-2">
                <Mark provider={p} size={12} /> {task.config.cloud ? AGENT_NAME[p] : `${modelName(p, model)}, ${effortText(effort)}`}
              </span>
            );
          })}
          {showMetrics && task.ms !== undefined && <span>{formatDuration(task.ms)}</span>}
          {onPlan && <span>{task.config.partner ? 'con gli abbonamenti' : 'con l’abbonamento'}</span>}
          {showMetrics && !onPlan && (task.demo || task.usage) && (
            <span>{task.demo ? 'demo, nessun costo' : `circa ${formatCost(task.cost ?? 0)}`}</span>
          )}
        </p>
      )}
    </article>
  );
});

/** Il lavoro finito nel cloud: resta su un ramo a parte finché l'utente non accetta la richiesta di modifica. */
function Result({
  result: r,
  base,
  isLast,
  busy,
  onChanges,
  onPull,
}: {
  result: CodeResult;
  base: string;
  isLast: boolean;
  busy: boolean;
  onChanges: () => void;
  onPull: () => void;
}) {
  return (
    <div className="pane flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[26px] py-3.5 pr-3.5 pl-5">
      <span className="flex min-w-52 flex-1 items-start gap-3">
        <GitPullRequest size={19} className="mt-0.5 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="block font-medium">{r.pull ? 'La richiesta di modifica è su GitHub' : 'Il lavoro è pronto su GitHub'}</span>
          <span className="block text-sm text-muted">
            {r.pull ? `Quando la accetti, le modifiche entrano in ${base}.` : `È nel ramo ${r.branch}. ${base} non è cambiato.`}
          </span>
        </span>
      </span>
      {isLast && (
        <span className="flex flex-wrap gap-2">
          <Button onClick={onChanges}>Vedi le modifiche</Button>
          {!r.pull && (
            <Button variant="primary" disabled={busy} onClick={onPull}>
              Apri richiesta di modifica
            </Button>
          )}
          {r.pull && (
            <a href={r.pull} target="_blank" rel="noreferrer" className={buttonClass('primary')}>
              Vai su GitHub <ExternalLink size={15} />
            </a>
          )}
        </span>
      )}
    </div>
  );
}

/** Se l'ultimo passaggio è già finito, l'agente sta decidendo il prossimo. */
function isThinking(items: CodeItem[]) {
  const last = items.at(-1);
  return !(last?.status === 'running' && 'text' in last && last.text);
}

function Items({ items, onOpen }: { items: CodeItem[]; onOpen: () => void }) {
  return group(items).map((g) =>
    Array.isArray(g) ? <Looks key={g[0].id} items={g} onOpen={onOpen} /> : <Item key={g.id} item={g} onOpen={onOpen} />,
  );
}

/** Nei lavori più vecchi, il prompt che un agente da solo preparava prima di cominciare: chiuso, ma sempre consultabile. */
function Brief({ step, items, onOpen }: { step: CodeStep; items: CodeItem[]; onOpen: () => void }) {
  const running = step.status === 'running';
  const now = useNow(running);
  const doing = {
    running: 'Trasforma la tua richiesta in istruzioni complete',
    done: 'Apri per leggere le istruzioni usate per il lavoro',
    error: 'Non riuscito, si usa la tua richiesta',
  }[step.status];
  return (
    <details className="group/card pane overflow-hidden rounded-[20px]" onToggle={(e) => e.currentTarget.open && onOpen()}>
      <summary className="press flex min-h-15 cursor-pointer list-none items-center gap-3 rounded-[20px] px-4 py-2 [&::-webkit-details-marker]:hidden">
        <Mark provider={step.provider} size={20} working={running} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{running ? 'Prepara il prompt' : 'Prompt preparato'}</span>
          <span className="block truncate text-sm text-muted">{(running && activity(items.at(-1))) || doing}</span>
        </span>
        <span className="text-sm text-faint tabular-nums">{formatDuration(step.ms ?? now - step.startedAt)}</span>
        <ChevronDown size={16} className="shrink-0 text-faint transition-[rotate] duration-300 group-open/card:rotate-180" />
      </summary>
      <div className="space-y-3 border-t border-line p-4">
        {items.length ? <Items items={items} onOpen={onOpen} /> : <p className="text-[15px] text-muted">Ancora nulla da leggere.</p>}
      </div>
    </details>
  );
}

const ABOUT: Record<CodeStep['kind'], string> = {
  brief: 'decide come procedere',
  plan: 'dà il suo parere',
  split: 'aggiorna il piano',
  agree: 'valuta il piano',
  work: 'fa il lavoro',
  join: 'prova il risultato',
  answer: 'risponde',
  review: 'controlla',
  fix: 'rivede il lavoro',
};
const VERDICT: Partial<Record<CodeStep['kind'], [yes: string, no: string]>> = {
  agree: ['Il piano va bene', 'Ha cambiato il piano'],
  review: ['Il lavoro va bene', 'Ci sono cose da rivedere'],
};

/** Interventi che finiscono con il resoconto per l'utente. */
const REPORTS = new Set<CodeStep['kind']>(['work', 'join', 'answer', 'fix']);

const TALKS = new Set<CodeStep['kind']>(['brief', 'split', 'agree', 'review']);
/** Chi unisce a volte fa anche la sua parte: allora è lavoro. */
const purposeOf = (s: CodeStep): Purpose => (TALKS.has(s.kind) ? 'talk' : s.kind === 'join' && !s.split ? 'join' : 'work');

/** Interventi che svolgono una parte del piano. */
const DOES = new Set<CodeStep['kind']>(['plan', 'work', 'join']);

/** Il lavoro a due, come una chat. Alla fine si chiude e resta il resoconto per l'utente. */
function Together({ task, steps, showMetrics, onOpen }: { task: CodeTask; steps: CodeStep[]; showMetrics: boolean; onOpen: () => void }) {
  const running = task.status === 'running';
  const now = useNow(running);
  const itemsOf = (s: CodeStep) => task.items.filter((i) => i.step === s.id);
  const last = running ? undefined : steps.findLast((s) => REPORTS.has(s.kind) && (s.kind === 'join' || !s.split) && s.status === 'done');
  const report = last && message(itemsOf(last))?.text;
  const busy = steps.filter((s) => s.status === 'running');
  const elapsed = formatDuration(task.ms ?? now - task.createdAt);
  const status = running
    ? task.ask
      ? 'Aspettano il tuo permesso'
      : busy.length > 1
        ? 'Ognuno fa la sua parte'
        : busy.length
          ? `${AGENT_NAME[busy[0].provider]} ${ABOUT[busy[0].kind]}`
          : 'Al lavoro'
    : task.status === 'done'
      ? `Lavoro concluso in ${elapsed}`
      : task.status === 'stopped'
        ? 'Lavoro interrotto'
        : 'Lavoro non completato';
  return (
    <>
      <Table status={status} elapsed={elapsed} running={running} auto={!report} onInspect={onOpen} foot={showMetrics && <SpentSummary steps={steps.map((s) => ({ ...s, purpose: purposeOf(s) }))} />}>
        {steps.filter((s) => !s.joined).map((s) => (
          <Said key={s.id} step={s} items={itemsOf(s)} live={running} paused={!!task.ask} below={!!report && s === last} showMetrics={showMetrics} onOpen={onOpen} />
        ))}
      </Table>
      {report && <Markdown text={report} className="px-1 text-[17px]" />}
    </>
  );
}

type Text = Extract<CodeItem, { kind: 'text' }>;
/** L'ultimo testo di un intervento è ciò che dice all'altro o all'utente. */
const message = (items: CodeItem[]) => items.findLast((i): i is Text => i.kind === 'text' && !!i.text);

/** Un intervento: il messaggio e, da aprire, ciò che ha fatto per scriverlo. */
function Said({
  step: s,
  items,
  live,
  paused,
  below,
  showMetrics,
  onOpen,
}: {
  step: CodeStep;
  items: CodeItem[];
  live: boolean;
  /** Qualcuno aspetta un permesso. */
  paused: boolean;
  /** Il testo è già mostrato sotto, come resoconto. */
  below: boolean;
  showMetrics: boolean;
  onOpen: () => void;
}) {
  const running = s.status === 'running';
  const verdict = VERDICT[s.kind];
  const said = message(items);
  // Mentre lavora conta l'ultima cosa: se dopo un testo ha ripreso a fare altro, si mostra quello.
  const writing = said && (!running || said === items.at(-1)) ? said : undefined;
  const text = writing && (verdict ? withoutVerdict(withoutSplit(writing.text)) : withoutSplit(writing.text));
  const links = items.filter((i) => i.kind === 'look' && i.url);
  const acts = items.filter((i) => i !== writing && !links.includes(i));
  const doing = running && !writing && activity(items.at(-1));
  return (
    <Message
      provider={s.provider}
      name={AGENT_NAME[s.provider]}
      about={s.split && (s.kind === 'work' || s.kind === 'plan') ? 'fa la sua parte' : s.split && s.kind === 'join' ? 'fa la sua parte e completa il lavoro' : ABOUT[s.kind]}
      at={running ? undefined : s.startedAt + (s.ms ?? 0)}
      live={live}
      spent={showMetrics && s.usage && <SpentLine usage={s.usage} />}
      typing={running && !text && !paused}
      verdict={verdict && s.status === 'done' ? { agrees: !!s.agrees, text: verdict[s.agrees ? 0 : 1] } : undefined}
      error={s.status === 'error' ? 'Non è riuscito a finire.' : undefined}
    >
      {DOES.has(s.kind) && s.split && <PartList split={{ parts: partsOf(s.split, s.provider) }} className="mb-2 font-medium" />}
      {links.length > 0 && <Items items={links} onOpen={onOpen} />}
      {doing && <p className="truncate text-muted">{doing}</p>}
      {below ? (
        <p className="text-muted">Il resoconto è qui sotto.</p>
      ) : (
        text && (
          <Clamp running={running} onOpen={onOpen}>
            <Markdown text={text} />
          </Clamp>
        )
      )}
      {!DOES.has(s.kind) && isShared(s.split ?? null) && <PartList split={s.split!} names={AGENT_NAME} className="mt-3 border-t border-line pt-3 pb-1" />}
      {acts.length > 0 && <Acts items={acts} onOpen={onOpen} />}
      {s.status === 'done' && !text && !below && !acts.length && <p className="text-muted">Fatto.</p>}
    </Message>
  );
}

/** Letture, modifiche e comandi: in una riga, con i dettagli da aprire. */
function Acts({ items, onOpen }: { items: CodeItem[]; onOpen: () => void }) {
  const count = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '');
  const files = new Set(items.flatMap((i) => (i.kind === 'edit' ? i.files.map((f) => f.path) : []))).size;
  const title =
    [
      count(items.filter((i) => i.kind === 'look').length, 'lettura', 'letture'),
      count(files, 'file modificato', 'file modificati'),
      count(items.filter((i) => i.kind === 'command').length, 'comando', 'comandi'),
    ]
      .filter(Boolean)
      .join(', ') || 'Appunti';
  return (
    <details className="group/acts mt-1.5" onToggle={(e) => e.currentTarget.open && onOpen()}>
      <summary className="press flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-full text-sm text-muted hover:text-text [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown size={14} className="shrink-0 transition-[rotate] duration-300 group-open/acts:rotate-180" />
      </summary>
      <div className="space-y-2.5 pt-1.5 pb-1">
        <Items items={items} onOpen={onOpen} />
      </div>
    </details>
  );
}

/** Il verdetto si mostra a parte, con parole normali. */
const withoutVerdict = (text: string) => text.replace(/\n*[*_`#\s]*VERDETTO.*$/is, '');

/** Cosa sta facendo, in una riga. */
function activity(i: CodeItem | undefined): string | undefined {
  if (i?.kind === 'look') return i.text;
  if (i?.kind === 'edit') return editTitle(i.files);
  if (i?.kind === 'command') return `Esegue ${i.command.split('\n')[0]}`;
}

type Look = Extract<CodeItem, { kind: 'look' }>;

/** Letture e ricerche di fila stanno in una riga sola. */
function group(items: CodeItem[]): (CodeItem | Look[])[] {
  const out: (CodeItem | Look[])[] = [];
  for (const i of items) {
    const last = out.at(-1);
    if (i.kind !== 'look') out.push(i);
    else if (Array.isArray(last)) last.push(i);
    else out.push([i]);
  }
  return out;
}

function Looks({ items, onOpen }: { items: Look[]; onOpen: () => void }) {
  const last = items.at(-1)!;
  if (items.length === 1) return <Line icon={<Eye size={16} />} running={last.status === 'running'} text={last.text} url={last.url} />;
  return (
    <Fold
      icon={<Eye size={16} />}
      running={last.status === 'running'}
      title={last.status === 'running' ? last.text : `${items.length} letture e ricerche`}
      onOpen={onOpen}
    >
      <ul className="space-y-1 px-4 py-3 text-[15px] text-muted">
        {items.map((i) => (
          <li key={i.id} className="[overflow-wrap:anywhere]">
            {i.text}
            {i.url && (
              <a href={i.url} target="_blank" rel="noreferrer" className="ml-2 underline underline-offset-4 hover:text-text">
                Apri
              </a>
            )}
          </li>
        ))}
      </ul>
    </Fold>
  );
}

function Line({ icon, text, running, url }: { icon: ReactNode; text: string; running: boolean; url?: string }) {
  return (
    <p className="flex items-center gap-2.5 px-1 text-[15px] text-muted">
      <span className="shrink-0">{icon}</span>
      <span className={cx('truncate', running && 'animate-think')}>{text}</span>
      {url && (
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 underline underline-offset-4 hover:text-text">
          Apri <ExternalLink size={13} />
        </a>
      )}
    </p>
  );
}

/** Riga che si apre per vedere il dettaglio. */
function Fold({
  icon,
  title,
  mono,
  side,
  running,
  failed,
  onOpen,
  children,
}: {
  icon: ReactNode;
  title: string;
  mono?: boolean;
  side?: ReactNode;
  running?: boolean;
  failed?: boolean;
  onOpen: () => void;
  children?: ReactNode;
}) {
  return (
    <details className="group pane overflow-hidden rounded-[20px]" onToggle={(e) => e.currentTarget.open && onOpen()}>
      <summary className="press flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-[20px] px-4 py-2 [&::-webkit-details-marker]:hidden">
        <span className={cx('shrink-0', failed ? 'text-danger' : 'text-muted')}>{icon}</span>
        <span className={cx('min-w-0 flex-1 truncate', mono ? 'font-mono text-sm' : 'text-[15px]', running && 'animate-think')}>
          {title}
        </span>
        {side}
        {failed && <span className="text-sm text-danger">Non riuscito</span>}
        <ChevronDown size={16} className="shrink-0 text-faint transition-[rotate] duration-300 group-open:rotate-180" />
      </summary>
      <div className="border-t border-line">{children}</div>
    </details>
  );
}

const CHANGE = { add: 'Crea', update: 'Modifica', delete: 'Elimina' } as const;

function editTitle(files: FileChange[]): string {
  return files.length === 1 ? `${CHANGE[files[0].kind]} ${files[0].path}` : `Modifica ${files.length} file`;
}

function Item({ item: i, onOpen }: { item: Exclude<CodeItem, never>; onOpen: () => void }) {
  const running = i.status === 'running';
  const failed = i.status === 'error';
  switch (i.kind) {
    case 'text':
      return i.text ? <Markdown text={i.text} className="px-1 text-[17px]" /> : null;
    case 'note':
      return i.text ? <Markdown text={i.text} className="px-1 text-[15px] text-muted" /> : null;
    case 'command':
      return (
        <Fold icon={<Terminal size={16} />} title={i.command.split('\n')[0]} mono running={running} failed={failed} onOpen={onOpen}>
          <pre className="max-h-96 overflow-auto px-4 py-3 font-mono text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted">
            {i.command.includes('\n') && <span className="mb-3 block text-text">{i.command}</span>}
            {i.output || (running ? 'In esecuzione…' : 'Nessun messaggio.')}
          </pre>
        </Fold>
      );
    case 'edit': {
      const total = countLines(i.files.map((f) => f.diff ?? '').join('\n'));
      return (
        <Fold
          icon={<FilePen size={16} />}
          title={editTitle(i.files)}
          running={running}
          failed={failed}
          onOpen={onOpen}
          side={
            total.added + total.removed > 0 && (
              <span className="shrink-0 text-sm tabular-nums">
                <span className="text-[#8fe3b8]">+{total.added}</span> <span className="text-danger">−{total.removed}</span>
              </span>
            )
          }
        >
          {i.problem && <p className="px-4 py-3 text-[15px] text-muted">{i.problem}</p>}
          {i.files.map((f) => (
            <div key={f.path}>
              {(i.files.length > 1 || !f.diff) && (
                <p className="px-4 pt-3 pb-2 text-[15px] [overflow-wrap:anywhere] text-muted">
                  {CHANGE[f.kind]} {f.path}
                </p>
              )}
              {!f.diff && f.kind !== 'delete' && !i.problem && !running && (
                <p className="px-4 pb-3 text-[15px] text-muted">
                  Codex non comunica le righe cambiate. Se la cartella usa Git, le trovi in “Vedi le modifiche”, in alto a destra.
                </p>
              )}
              {f.diff && <Diff text={f.diff} className="max-h-96" />}
            </div>
          ))}
        </Fold>
      );
    }
    case 'todo':
      return (
        <ul className="pane space-y-1.5 rounded-[20px] px-4 py-3 text-[15px]">
          {i.todos.map((t, n) => (
            <li key={n} className={cx('flex items-start gap-2.5', t.done && 'text-muted')}>
              {t.done ? <Check size={16} className="mt-0.5 shrink-0" /> : <Circle size={16} className="mt-0.5 shrink-0 text-faint" />}
              <span>
                {t.text}
                {t.done && <span className="sr-only"> (fatto)</span>}
              </span>
            </li>
          ))}
        </ul>
      );
    default:
      return null;
  }
}

/** L'agente è fermo finché non arriva una risposta. */
function AskBox({
  ask,
  name,
  onAnswer,
}: {
  ask: Ask;
  name: string;
  onAnswer: (a: { allow: boolean; always?: boolean; auto?: boolean }) => void;
}) {
  const [sent, setSent] = useState(false);
  const answer = (a: { allow: boolean; always?: boolean; auto?: boolean }) => {
    setSent(true);
    onAnswer(a);
    // Se la risposta non arriva al server il riquadro resta: i pulsanti devono tornare utilizzabili.
    setTimeout(() => setSent(false), 3000);
  };
  return (
    <section aria-label="Richiesta di permesso" className="glass animate-rise overflow-hidden rounded-[26px] ring-1 ring-white/30">
      <div className="flex gap-3 px-5 pt-4 pb-3">
        <ShieldQuestion size={20} className="mt-0.5 shrink-0" />
        <p>
          <span className="text-muted">{name} chiede: </span>
          <span className="font-medium">{ask.title}</span>
        </p>
      </div>
      <pre className="mx-3 max-h-48 overflow-auto rounded-[16px] bg-black/35 px-4 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {ask.detail}
      </pre>
      {ask.diff && <Diff text={ask.diff} className="mx-3 mt-2 max-h-72 rounded-[16px] bg-black/35" />}
      <div className="flex flex-wrap gap-2 p-3">
        <Button variant="primary" disabled={sent} onClick={() => answer({ allow: true })}>
          Consenti
        </Button>
        {ask.always && (
          <Button disabled={sent} onClick={() => answer({ allow: true, always: true })}>
            {ask.diff ? 'Consenti tutte le modifiche di questo lavoro' : 'Consenti sempre in questo lavoro'}
          </Button>
        )}
        <Button disabled={sent} onClick={() => answer({ allow: true, auto: true })}>
          Consenti tutto e non chiedere più
        </Button>
        <Button variant="ghost" disabled={sent} onClick={() => answer({ allow: false })}>
          Rifiuta
        </Button>
      </div>
    </section>
  );
}
