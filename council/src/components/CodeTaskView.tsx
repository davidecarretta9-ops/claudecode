'use client';

import { AlertTriangle, Check, ChevronDown, Circle, ExternalLink, Eye, FilePen, GitPullRequest, Info, ShieldQuestion, Terminal } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import { AGENT_NAME, countLines, crewName, soloConfig, type Ask, type CodeItem, type CodeResult, type CodeStep, type CodeTask, type FileChange } from '@/lib/code';
import { effortText, modelName, otherProvider } from '@/lib/catalog';
import { formatCost, formatDuration } from '@/lib/format';
import { isShared, partsOf, withoutSplit, type Split } from '@/lib/split';
import type { ErrorCode, Provider } from '@/lib/types';
import { Attachments } from './Attachments';
import { Diff } from './Diff';
import { Markdown } from './Markdown';
import { PartList } from './PartList';
import { useNow } from './Roundtable';
import { Button, buttonClass, cx, Logo, Mark } from './ui';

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
  const brief = task.steps?.find((s) => s.kind === 'brief');
  const steps = task.steps?.filter((s) => s !== brief);
  const together = !!steps?.length;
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
      {together ? <Steps task={task} steps={steps} onOpen={onInspect} /> : <Items items={items} onOpen={onInspect} />}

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
          {(task.config.partner ? [provider, otherProvider(provider)] : [provider]).map((p) => {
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

/** Il prompt preparato prima del lavoro: chiuso, ma sempre consultabile. */
function Brief({ step, items, onOpen }: { step: CodeStep; items: CodeItem[]; onOpen: () => void }) {
  const { split } = step;
  return (
    <Card
      provider={step.provider}
      title={step.status === 'running' ? 'Prepara il prompt' : 'Prompt preparato'}
      step={step}
      items={items.map(withoutBlock)}
      now={useNow(step.status === 'running')}
      onOpen={onOpen}
      idle={{
        running: 'Trasforma la tua richiesta in istruzioni complete',
        done: 'Apri per leggere le istruzioni usate per il lavoro',
        error: 'Non riuscito, si usa la tua richiesta',
      }}
    >
      {isShared(split ?? null) && <PartList split={split!} names={AGENT_NAME} className="border-t border-line px-4 py-3" />}
    </Card>
  );
}

const STEP_TITLE: Record<CodeStep['kind'], string> = {
  brief: 'Prepara il prompt',
  plan: 'Dà il suo parere',
  split: 'Aggiorna il piano',
  agree: 'Valuta il piano',
  work: 'Fa il lavoro',
  join: 'Unisce le due parti',
  answer: 'Risponde',
  review: 'Controlla',
  fix: 'Rivede il lavoro',
};
/** Come si riassume un intervento finito e chiuso. */
const DONE: Partial<Record<CodeStep['kind'], string>> = {
  plan: 'Ha dato il suo parere',
  split: 'Ha aggiornato il piano',
  work: 'Lavoro fatto, poi rivisto',
  join: 'Parti unite, poi riviste',
};
const VERDICT: Partial<Record<CodeStep['kind'], [yes: string, no: string]>> = {
  agree: ['Il piano va bene', 'Chiede di cambiare il piano'],
  review: ['Il lavoro va bene', 'Ci sono cose da rivedere'],
};

/** Interventi che finiscono con il resoconto per l'utente. */
const REPORTS = new Set<CodeStep['kind']>(['work', 'join', 'answer', 'fix']);

/**
 * Il lavoro a due, un intervento alla volta, con le due parti affiancate. Resta aperto solo ciò che serve
 * leggere: l'intervento in corso e l'ultimo resoconto. Gli altri si chiudono in una riga.
 */
function Steps({ task, steps, onOpen }: { task: CodeTask; steps: CodeStep[]; onOpen: () => void }) {
  const live = task.status === 'running';
  const now = useNow(live);
  const itemsOf = (s: CodeStep) => task.items.filter((i) => i.step === s.id);
  const all = steps.filter((s) => s.kind === 'plan').toSorted((a) => (a.provider === 'openai' ? -1 : 1));
  // I lavori più vecchi cominciavano con un piano di ognuno.
  const plans = all.length > 1 ? all : [];
  const planning = steps.length === plans.length;
  const parts = steps.filter((s) => s.kind === 'work' && s.split);
  const report = steps.findLast((s) => REPORTS.has(s.kind) && !s.split && s.status === 'done');
  return (
    <>
      {plans.length > 0 && (
        <section aria-label="Piani" className="space-y-2.5">
        <p className="flex items-center gap-2.5 px-1 text-[15px] text-muted" role="status">
          <Logo size={16} working={planning && live} />
          {planning && live
            ? 'Ognuno studia la richiesta e prepara un piano'
            : plans.every((s) => s.status === 'done')
              ? `${crewName(task.config)} hanno preparato i piani`
              : 'Piani incompleti'}
        </p>
        <div className="grid items-start gap-2.5 md:grid-cols-2">
          {plans.map((s) => (
            <Card
              key={s.id}
              provider={s.provider}
              step={s}
              items={itemsOf(s)}
              now={now}
              onOpen={onOpen}
              idle={{ running: 'Studia la richiesta', done: 'Piano pronto', error: 'Non consegnato' }}
            />
          ))}
        </div>
        </section>
      )}
      {steps
        .filter((s) => !plans.includes(s))
        .map((s) => {
          if (parts.includes(s)) return s === parts[0] && <Parts key={s.id} task={task} split={s.split!} works={parts} now={now} onOpen={onOpen} />;
          const verdict = VERDICT[s.kind];
          const items = itemsOf(s).map(verdict ? withoutVerdict : s.kind === 'split' ? withoutBlock : (i) => i);
          if (s.status === 'done' && s !== report) {
            return (
              <Card
                key={s.id}
                provider={s.provider}
                step={s}
                items={items}
                now={now}
                onOpen={onOpen}
                idle={{ running: '', done: verdict ? verdict[s.agrees ? 0 : 1] : DONE[s.kind], error: '' }}
              >
                {isShared(s.split ?? null) && <PartList split={s.split!} names={AGENT_NAME} className="border-t border-line px-4 py-3" />}
              </Card>
            );
          }
          return (
            <section key={s.id} aria-label={`${AGENT_NAME[s.provider]}: ${STEP_TITLE[s.kind]}`} className="space-y-4 border-t border-line pt-5">
              <h3 className="flex items-center gap-2.5 px-1">
                <Mark provider={s.provider} size={18} working={s.status === 'running'} />
                <span className="font-semibold">{AGENT_NAME[s.provider]}</span>
                <span className="text-[15px] text-muted">{STEP_TITLE[s.kind]}</span>
                <span className="ml-auto text-sm text-faint tabular-nums">{formatDuration(s.ms ?? now - s.startedAt)}</span>
              </h3>
              <Items items={items} onOpen={onOpen} />
              {s.status === 'running' && !task.ask && isThinking(items) && (
                <p className="animate-think px-1 text-muted" role="status">
                  Lavora
                </p>
              )}
            </section>
          );
        })}
    </>
  );
}

/** Le due parti affiancate: si vede cosa sta facendo ognuno, i dettagli si aprono. */
function Parts({ task, split, works, now, onOpen }: { task: CodeTask; split: Split; works: CodeStep[]; now: number; onOpen: () => void }) {
  const live = task.status === 'running';
  return (
    <section aria-label="Lavoro diviso" className="space-y-3 border-t border-line pt-5">
      <h3 className="flex items-center gap-2.5 px-1">
        <Logo size={18} working={works.some((s) => s.status === 'running')} />
        <span className="font-semibold">Ognuno fa la sua parte</span>
      </h3>
      <div className="grid items-start gap-2.5 md:grid-cols-2">
        {(['openai', 'anthropic'] as const).map((p) => {
          const step = works.find((s) => s.provider === p);
          return (
            <Card
              key={p}
              provider={p}
              step={step}
              items={task.items.filter((i) => step && i.step === step.id)}
              now={now}
              onOpen={onOpen}
              idle={{
                running: 'Lavora',
                done: 'Parte finita',
                error: 'Parte non finita',
                waiting: live ? `Comincia dopo ${AGENT_NAME[otherProvider(p)]}` : 'Parte non cominciata',
              }}
            >
              <PartList split={{ parts: partsOf(split, p) }} className="border-t border-line px-4 py-3" />
            </Card>
          );
        })}
      </div>
    </section>
  );
}

/** Il verdetto si mostra a parte, con parole normali. */
const withoutVerdict = (i: CodeItem): CodeItem =>
  i.kind === 'text' ? { ...i, text: i.text.replace(/\n*[*_`#\s]*VERDETTO.*$/is, '') } : i;

/** Il blocco con la divisione è per Council: a chi legge si mostrano le parti. */
const withoutBlock = (i: CodeItem): CodeItem => (i.kind === 'text' ? { ...i, text: withoutSplit(i.text) } : i);

/** Cosa sta facendo, in una riga. */
function activity(i: CodeItem | undefined): string | undefined {
  if (i?.kind === 'look') return i.text;
  if (i?.kind === 'edit') return editTitle(i.files);
  if (i?.kind === 'command') return `Esegue ${i.command.split('\n')[0]}`;
}

function Card({
  provider,
  title = AGENT_NAME[provider],
  step,
  items,
  now,
  idle,
  onOpen,
  children,
}: {
  provider: Provider;
  title?: string;
  /** Assente se non ha ancora cominciato. */
  step?: CodeStep;
  items: CodeItem[];
  now: number;
  idle: Record<CodeStep['status'], string | undefined> & { waiting?: string };
  onOpen: () => void;
  children?: ReactNode;
}) {
  const running = step?.status === 'running';
  const doing = (running && activity(items.at(-1))) || (step ? idle[step.status] : idle.waiting);
  return (
    <div className="pane min-w-0 overflow-hidden rounded-[20px]">
      <details className="group/card" onToggle={(e) => e.currentTarget.open && onOpen()}>
        <summary className="press flex min-h-15 cursor-pointer list-none items-center gap-3 rounded-[20px] px-4 py-2 [&::-webkit-details-marker]:hidden">
          <Mark provider={provider} size={20} working={running} />
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{title}</span>
            <span className="block truncate text-sm text-muted">{doing}</span>
          </span>
          {step && <span className="text-sm text-faint tabular-nums">{formatDuration(step.ms ?? now - step.startedAt)}</span>}
          <ChevronDown size={16} className="shrink-0 text-faint transition-[rotate] duration-300 group-open/card:rotate-180" />
        </summary>
        <div className="space-y-3 border-t border-line p-4">
          {items.length ? <Items items={items} onOpen={onOpen} /> : <p className="text-[15px] text-muted">Ancora nulla da leggere.</p>}
        </div>
      </details>
      {children}
    </div>
  );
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
          {i.todos.map((t) => (
            <li key={t.text} className={cx('flex items-start gap-2.5', t.done && 'text-muted')}>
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
