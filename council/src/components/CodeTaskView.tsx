'use client';

import { AlertTriangle, Check, ChevronDown, Circle, Eye, FilePen, Info, ShieldQuestion, Terminal } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import { AGENT_NAME, countLines, type Ask, type CodeItem, type CodeTask, type FileChange } from '@/lib/code';
import { EFFORT_LABEL, modelName } from '@/lib/catalog';
import { formatCost, formatDuration } from '@/lib/format';
import type { ErrorCode } from '@/lib/types';
import { Diff } from './Diff';
import { Markdown } from './Markdown';
import { Button, cx, Mark } from './ui';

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
}: {
  task: CodeTask;
  isLast: boolean;
  showMetrics: boolean;
  onAnswer: (taskId: string, ask: Ask, answer: { allow: boolean; always?: boolean }) => void;
  onRetry: (prompt: string) => void;
  onSettings: () => void;
  onConfig: () => void;
  /** L'utente apre un riquadro per leggere: la pagina smette di seguire il fondo. */
  onInspect: () => void;
}) {
  const running = task.status === 'running';
  const { provider } = task.config;
  const last = task.items.at(-1);
  // Se l'ultimo passaggio è già finito, l'agente sta decidendo il prossimo.
  const thinking = running && !task.ask && !(last?.status === 'running' && 'text' in last && last.text);
  return (
    <article className="space-y-4">
      <div className="pane ml-auto w-fit max-w-[85%] rounded-[24px] rounded-br-lg px-5 py-3 text-[17px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {task.prompt}
      </div>

      {group(task.items).map((g) =>
        Array.isArray(g) ? <Looks key={g[0].id} items={g} onOpen={onInspect} /> : <Item key={g.id} item={g} onOpen={onInspect} />,
      )}

      {task.ask && (
        <AskBox key={task.ask.id} ask={task.ask} name={AGENT_NAME[provider]} onAnswer={(a) => onAnswer(task.id, task.ask!, a)} />
      )}

      {thinking && (
        <p className="flex items-center gap-2.5 px-1 text-muted" role="status">
          <Mark provider={provider} size={16} working />
          <span className="animate-think">{last ? 'Lavora' : `${AGENT_NAME[provider]} si prepara`}</span>
        </p>
      )}

      {task.notices.map((n) => (
        <p key={n} className="flex items-start gap-2 px-1 text-[15px] text-muted">
          <Info size={16} className="mt-0.5 shrink-0" /> {n}
        </p>
      ))}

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
              <Button onClick={() => onRetry(task.prompt)}>Riprova</Button>
            </span>
          )}
        </div>
      )}

      {!running && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-sm text-faint">
          <Mark provider={provider} size={12} />
          <span>
            {modelName(provider, task.config.model)}, sforzo {EFFORT_LABEL[task.config.effort].toLowerCase()}
          </span>
          {showMetrics && task.ms !== undefined && <span>{formatDuration(task.ms)}</span>}
          {showMetrics && (task.demo || task.usage) && (
            <span>{task.demo ? 'demo, nessun costo' : `circa ${formatCost(task.cost ?? 0)}`}</span>
          )}
        </p>
      )}
    </article>
  );
});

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
  if (items.length === 1) return <Line icon={<Eye size={16} />} running={last.status === 'running'} text={last.text} />;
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
          </li>
        ))}
      </ul>
    </Fold>
  );
}

function Line({ icon, text, running }: { icon: ReactNode; text: string; running: boolean }) {
  return (
    <p className="flex items-center gap-2.5 px-1 text-[15px] text-muted">
      <span className="shrink-0">{icon}</span>
      <span className={cx('truncate', running && 'animate-think')}>{text}</span>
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
  onAnswer: (a: { allow: boolean; always?: boolean }) => void;
}) {
  const [sent, setSent] = useState(false);
  const answer = (a: { allow: boolean; always?: boolean }) => {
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
        <Button variant="ghost" disabled={sent} onClick={() => answer({ allow: false })}>
          Rifiuta
        </Button>
      </div>
    </section>
  );
}
