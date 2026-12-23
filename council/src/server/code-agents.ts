import type { CanUseTool, EffortLevel, HookCallback, PermissionUpdate, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ModelReasoningEffort, ThreadEvent, ThreadItem } from '@openai/codex-sdk';
import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { estimateCost } from '@/lib/catalog';
import { SEARCH_PRICE } from '@/lib/bots';
import { clip, type Access, type Ask, type CodeConfig, type CodeEvent, type CodeItem, type CodeStep, type FileChange } from '@/lib/code';
import { covers } from '@/lib/split';
import type { ErrorCode, Provider, Usage } from '@/lib/types';
import { NO_USE, subtractUsage } from '@/lib/tokens';
import { agentEnv, agentHome, loginFiles, packageCaches, planMemories, secretPlaces } from './agent-env';
import { dataDir, type AgentMemory } from './db';
import type { AgentFiles } from './files';
import { appError, CouncilError } from './errors';
import { assertPlanSession, CLAUDE_ERROR, claudePlanOptions, codeFrom, codexEvents, planError, setting, without } from './plan-programs';
import { claudeCounter, claudeUsage, codexUsage, watchCodex } from './meter';

export interface Answer {
  allow: boolean;
  /** Vale per tutto il lavoro in corso. */
  always?: boolean;
  /** Da adesso, in questo lavoro, non chiedere più nulla. */
  auto?: boolean;
}

export interface AgentCall {
  config: CodeConfig;
  /** Il permesso dato dall'utente a tutto il lavoro. `config.access` è quello della fase in corso, che può essere più stretto. */
  granted: Access;
  prompt: string;
  /** Copie degli allegati: Claude deve avere accesso alla loro cartella, Codex riceve subito le immagini. */
  files?: Pick<AgentFiles, 'dir' | 'images'>;
  /** Fase del lavoro. Manca quando un agente solo fa tutto. */
  stage?: CodeStep['kind'];
  /** File affidati all'altro agente, che ci sta lavorando adesso. Per Claude il divieto è tecnico, Codex riceve solo l'istruzione. */
  avoid?: string[];
  /** Senza ricordi e senza lasciarne: per chi controlla costa meno che rileggere i lavori precedenti. */
  fresh?: boolean;
  /** Null: lavora con l'abbonamento dell'utente. */
  apiKey: string | null;
  memory: AgentMemory | null;
  signal: AbortSignal;
  emit: (ev: Exclude<CodeEvent, { type: 'end' | 'ask' }>) => void;
  /** Si ferma finché l'utente non risponde. */
  ask: (ask: Omit<Ask, 'id'>) => Promise<Answer>;
  remember: (memory: AgentMemory | null) => void;
  /** Token usati finora, mentre lavora. Il conto finale arriva con l'evento `usage`. */
  onUsage?: (usage: Usage) => void;
}

/** Ciò che decide chi conduce il lavoro. Il resto (accesso, memoria, conteggi) lo aggiunge `runAgent`. */
export type StageCall = Omit<AgentCall, 'apiKey' | 'memory' | 'remember' | 'granted' | 'onUsage'>;

/** Svolge un lavoro. Termina quando ha finito, lancia un errore se qualcosa va storto. */
export type Agent = (call: AgentCall) => Promise<void>;

// ---------- In comune ----------

// A ogni passaggio l'agente rilegge tutta la conversazione: oltre questa misura la riassume, invece di trascinarla.
const COMPACT_AT = 200_000;
/** Quanto si rilegge di un comando che scrive molto. */
const OUTPUT_CHARS = 30_000;
const OUTPUT_TOKENS = 10_000;

const NOTE = `Rispondi nella lingua dell'utente e con parole semplici: chi legge può non essere uno sviluppatore.
Lavora con tutta la cura che serve: studia il codice che ti serve per capire davvero, risolvi il problema alla radice e consegna un risultato completo, non una versione ridotta.
Sii breve solo nei messaggi. Mentre lavori non commentare i singoli passaggi. Dopo una modifica il resoconto finale va da 1 a 4 frasi brevi: cosa è cambiato, se l'hai provato, cosa resta da fare. Niente elenchi di file, codice, titoli o ripetizioni della richiesta. Se è una domanda, rispondi in modo diretto, con la lunghezza che serve.
Non rileggere ciò che conosci già e non ripetere una prova se nulla è cambiato.`;

const ALONE = `
Lavori da solo: nessuno può risponderti. Non fare domande e non chiedere conferme: se qualcosa non è chiaro scegli la strada più prudente e dillo alla fine. Ogni comando è già approvato, ma usa solo quelli che servono alla richiesta. Se l'utente non l'ha chiesto, non pubblicare o inviare nulla all'esterno, non cancellare dati e non cambiare altro sul computer.`;

/** Uguale in ogni fase del lavoro: se cambiasse, il modello dovrebbe rileggere tutto da capo, a prezzo pieno. */
const notes = (granted: Access) => NOTE + (granted === 'auto' ? ALONE : '');

/** Percorso breve per i file della cartella, completo per gli altri. */
const shorten = (folder: string, file: string) => {
  const rel = path.relative(folder, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file || '.';
};

/**
 * I programmi degli agenti sono facoltativi. `turbopackIgnore` li cerca solo quando servono:
 * se mancano, il resto dell'app funziona e qui si spiega come installarli.
 */
export async function load<T>(fn: () => Promise<T>, provider: Provider): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    throw new CouncilError({
      code: 'internal',
      provider,
      message: 'Il programma dell’agente non è installato. Esegui `npm install` nella cartella di Council e riavvia.',
    });
  }
}

function agentError(provider: Provider, message: string, plan: boolean, code = codeFrom(message)): CouncilError {
  if (plan) return planError(provider, message, code);
  if (code !== 'internal') return new CouncilError(appError(code, provider, message));
  console.error(message);
  return new CouncilError({ code, provider, message: `L’agente si è fermato: ${message.slice(0, 300) || 'errore imprevisto'}` });
}

// ---------- Claude Agent ----------

const DENIED = 'L’utente non ha dato il permesso.';
const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const ALL_TOOLS = [...READ_TOOLS, 'Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch'];

type Input = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const prefix = (sign: string, text: string) => text.replace(/\n$/, '').split('\n').map((l) => sign + l).join('\n');

function proposedDiff(tool: string, input: Input): string {
  if (tool === 'Write') return prefix('+', str(input.content));
  return `${prefix('-', str(input.old_string))}\n${prefix('+', str(input.new_string))}`;
}

/** Come mostrare un'azione di Claude prima che finisca. */
function claudeItem(folder: string, id: string, tool: string, input: Input): CodeItem {
  const file = shorten(folder, str(input.file_path) || str(input.path));
  const look = (text: string): CodeItem => ({ id, status: 'running', kind: 'look', text });
  switch (tool) {
    case 'Bash':
      return { id, status: 'running', kind: 'command', command: str(input.command), output: '' };
    case 'Edit':
    case 'Write':
      return { id, status: 'running', kind: 'edit', files: [{ path: file, kind: 'update' }] };
    case 'Read':
      return look(`Legge ${file}`);
    case 'Glob':
    case 'Grep':
      return look(`Cerca “${str(input.pattern)}”${input.path ? ` in ${file}` : ''}`);
    case 'WebFetch':
      return look(`Apre ${str(input.url)}`);
    case 'WebSearch':
      return look(`Cerca sul web “${str(input.query)}”`);
    default:
      return look(`Usa ${tool}`);
  }
}

interface ToolResult {
  type?: string;
  structuredPatch?: { lines: string[] }[];
  content?: string;
}

/** Aggiunge l'esito a un'azione già mostrata. */
function finishItem(item: CodeItem, output: string, failed: boolean, raw: unknown): CodeItem {
  const status = failed ? 'error' : 'done';
  if (output.startsWith(DENIED)) output = 'Permesso negato.';
  if (item.kind === 'command') return { ...item, status, output: clip(output) };
  if (item.kind !== 'edit') return { ...item, status };
  if (failed) return { ...item, status, problem: clip(output, 600) };
  const r = (raw ?? {}) as ToolResult;
  const created = r.type === 'create';
  const diff = created ? prefix('+', str(r.content)) : (r.structuredPatch ?? []).map((h) => h.lines.join('\n')).join('\n…\n');
  return { ...item, status, files: item.files.map((f) => ({ ...f, kind: created ? 'add' : 'update', diff: clip(diff) })) };
}

function claudeQuestion(folder: string, tool: string, input: Input): Omit<Ask, 'id'> {
  const file = shorten(folder, str(input.file_path) || str(input.path));
  const away = path.isAbsolute(file);
  const outside = away ? ', fuori dalla cartella' : '';
  switch (tool) {
    case 'Bash':
      return {
        title: input.dangerouslyDisableSandbox
          ? 'Posso eseguire questo comando senza isolamento? Potrà modificare tutto il computer e usare internet.'
          : 'Posso eseguire questo comando?',
        detail: str(input.command),
      };
    case 'Edit':
    case 'Write':
      return { title: `Posso modificare questo file${outside}?`, detail: file, diff: clip(proposedDiff(tool, input)), outside: away };
    case 'Read':
    case 'Glob':
    case 'Grep':
      return { title: `Posso leggere qui${outside}?`, detail: file };
    case 'WebFetch':
      return { title: 'Posso aprire questa pagina web?', detail: str(input.url) };
    case 'WebSearch':
      return { title: 'Posso cercare sul web?', detail: str(input.query) };
    default:
      return { title: `Posso usare ${tool}?`, detail: clip(JSON.stringify(input, null, 2), 2000) };
  }
}

/** Il permesso "per tutto il lavoro" vale per la stessa azione, non apre altre cartelle. */
function lasting(tool: string, suggestions: PermissionUpdate[] = []): PermissionUpdate[] {
  const edits = tool === 'Edit' || tool === 'Write';
  return suggestions
    .filter((s) => (edits ? s.type === 'setMode' && s.mode === 'acceptEdits' : s.type === 'addRules' && s.behavior === 'allow'))
    .map((s) => ({ ...s, destination: 'session' }));
}

/** Le istruzioni del progetto. Le altre impostazioni in `.claude/` non si caricano: potrebbero concedere permessi o avviare programmi. */
async function projectNotes(folder: string): Promise<string> {
  const text = await readFile(path.join(/* turbopackIgnore: true */ folder, 'CLAUDE.md'), 'utf8').catch(() => '');
  return text.trim() ? `\n\n# Istruzioni del progetto (CLAUDE.md)\n\n${clip(text, 40_000)}` : '';
}

export const claudeAgent: Agent = async ({ config, granted, prompt, files, avoid = [], apiKey, memory, signal, emit, ask, remember, onUsage, fresh }) => {
  const { query } = await load(() => import(/* turbopackIgnore: true */ '@anthropic-ai/claude-agent-sdk'), 'anthropic');
  const { folder } = config;
  const plan = apiKey === null;
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();

  const canUseTool: CanUseTool = async (tool, input, { suggestions, suppressAlwaysAllowRule }) => {
    const always = suppressAlwaysAllowRule ? [] : lasting(tool, suggestions);
    const answer = await ask({ ...claudeQuestion(folder, tool, input), always: always.length > 0 });
    if (!answer.allow) {
      return { behavior: 'deny', message: `${DENIED} Prosegui senza, oppure spiega perché serve.` };
    }
    return { behavior: 'allow', updatedInput: input, ...(answer.always && { updatedPermissions: always }) };
  };

  // Una fase di sola lettura dentro un lavoro che poi modifica: gli strumenti restano gli stessi, così Claude
  // riusa ciò che ha già letto invece di ripagarlo, ma quelli che non leggono vengono rifiutati.
  const writes = granted !== 'read';
  const looking = writes && config.access === 'read';
  const onlyLook: HookCallback = async (input) =>
    input.hook_event_name !== 'PreToolUse' || READ_TOOLS.includes(input.tool_name)
      ? {}
      : {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: 'In questa fase puoi solo leggere i file.',
          },
        };

  /** Vale anche quando le modifiche sono già permesse e `canUseTool` non viene interpellato. */
  const notMine: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const file = shorten(folder, str((input.tool_input as Input | undefined)?.file_path));
    if (!covers(avoid, file)) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `${file} è nella parte dell’altro agente, che ci sta lavorando. Non modificarlo: se serve un cambiamento, scrivilo nel riassunto.`,
      },
    };
  };

  const open = new Map<string, CodeItem>();
  const put = (item: CodeItem) => {
    open.set(item.id, item);
    emit({ type: 'item', item });
  };
  /** Testi arrivati in diretta: il messaggio completo che segue li ripete. */
  const streamed = new Set<string>();
  let message = '';
  let stderr = '';
  let failure: { code?: ErrorCode; text: string } | null = null;
  const counter = claudeCounter(onUsage);
  let sessionId = '';

  try {
    const stream = query({
      prompt: looking ? `${prompt}\n\n(In questa fase funzionano solo ${READ_TOOLS.join(', ')}.)` : prompt,
      options: {
        cwd: folder,
        additionalDirectories: files && [files.dir],
        abortController: abort,
        canUseTool,
        ...(looking
          ? { hooks: { PreToolUse: [{ hooks: [onlyLook] }] } }
          : avoid.length && { hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [notMine] }] } }),
        verbatimPrompts: true,
        model: config.model,
        effort: config.effort as EffortLevel, // `codeEfforts` propone solo quelli di Claude
        resume: memory?.id,
        includePartialMessages: true,
        tools: writes ? ALL_TOOLS : READ_TOOLS,
        // 'dontAsk' nega in silenzio ciò che non è già permesso, cioè leggere dentro la cartella.
        permissionMode: ({ read: 'dontAsk', ask: 'default', edit: 'acceptEdits', auto: 'acceptEdits' } as const)[config.access],
        sandbox: {
          enabled: writes,
          // Senza isolamento (es. su Linux senza bubblewrap) ogni comando passa da una richiesta di permesso.
          failIfUnavailable: false,
          autoAllowBashIfSandboxed: granted === 'edit' || granted === 'auto',
          filesystem: { denyRead: secretPlaces() },
          credentials: { envVars: [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
        },
        // Le chiavi e le conversazioni di Council restano fuori portata anche se la cartella scelta le contiene.
        settings: {
          autoCompactWindow: COMPACT_AT,
          // Una conversazione che nessuno riprenderà non va tenuta pronta per un'ora: costa di più.
          ...(fresh && { promptCacheTtl: '5m' as const }),
          bashOutputMaxChars: OUTPUT_CHARS,
          permissions: { deny: ['Read', 'Edit'].flatMap((t) => [`${dataDir()}/**`, ...loginFiles()].map((p) => `${t}(/${p})`)) },
        },
        settingSources: [],
        strictMcpConfig: true,
        skills: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: notes(granted) + (await projectNotes(folder)) },
        ...(plan
          ? claudePlanOptions()
          : {
              env: agentEnv({
                ANTHROPIC_API_KEY: apiKey,
                ...(process.env.ANTHROPIC_BASE_URL && { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL }),
                CLAUDE_CONFIG_DIR: agentHome('claude'),
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
              }),
            }),
        stderr: (d) => {
          stderr = (stderr + d).slice(-2000);
        },
      },
    });

    for await (const m of stream) {
      counter.read(m);
      if (m.type === 'system' && m.subtype === 'init') {
        if (plan) assertPlanSession(m.apiKeySource);
        // Senza `counted`: se il lavoro si interrompe, il prossimo non sa quanto era già stato contato.
        sessionId = m.session_id;
        remember({ id: sessionId, plan, size: memory?.size, at: Date.now() });
      } else if (m.type === 'system' && m.subtype === 'model_refusal_fallback') {
        emit({ type: 'notice', text: 'I filtri di sicurezza hanno bloccato il modello scelto: ha proseguito un altro modello Claude.' });
      } else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
        const ev = m.event;
        if (ev.type === 'message_start') message = ev.message.id;
        else if (ev.type === 'content_block_start') {
          const kind = { text: 'text', thinking: 'note' }[ev.content_block.type as string] as 'text' | 'note' | undefined;
          if (kind) streamed.add(message);
          if (kind === 'text') put({ id: `${message}:${ev.index}`, status: 'running', kind, text: '' });
        } else if (ev.type === 'content_block_delta') {
          const id = `${message}:${ev.index}`;
          if (ev.delta.type === 'text_delta') emit({ type: 'delta', id, text: ev.delta.text });
          else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) {
            // Tra un'azione e l'altra Claude scrive brevi aggiornamenti; il ragionamento vero resta vuoto.
            if (!open.has(id)) put({ id, status: 'running', kind: 'note', text: '' });
            emit({ type: 'delta', id, text: ev.delta.thinking });
          }
        }
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        const text = m.message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        if (m.error) failure = { code: CLAUDE_ERROR[m.error], text };
        else if (text && !streamed.has(m.message.id)) put({ id: m.uuid, status: 'done', kind: 'text', text });
        for (const b of m.message.content) {
          if (b.type === 'tool_use') put(claudeItem(folder, b.id, b.name, b.input as Input));
        }
      } else if (m.type === 'user' && !m.parent_tool_use_id && Array.isArray(m.message.content)) {
        for (const b of m.message.content) {
          const item = b.type === 'tool_result' && open.get(b.tool_use_id);
          if (!item || b.type !== 'tool_result') continue;
          const output =
            typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');
          put(finishItem(item, output, !!b.is_error, m.tool_use_result));
        }
      } else if (m.type === 'result') {
        const { usage, cost, total } = claudeSpent(config.model, m, memory, counter.total());
        if (sessionId) remember({ id: sessionId, plan, counted: total, cost: m.total_cost_usd, size: counter.size(), at: Date.now() });
        emit({ type: 'usage', usage, cost: plan ? 0 : cost });
        if (m.subtype !== 'success') failure ??= { text: m.errors.join('\n') };
        else if (m.is_error) failure ??= { text: m.result };
        else failure = null; // un errore passeggero, poi superato
      }
    }
  } catch (e) {
    if (signal.aborted) return;
    if (e instanceof CouncilError) throw e;
    failure ??= { text: `${e instanceof Error ? e.message : ''} ${stderr}`.trim() };
  } finally {
    signal.removeEventListener('abort', stop);
  }
  if (!failure || signal.aborted) return;
  if (/no conversation found/i.test(failure.text)) {
    remember(null);
    throw new CouncilError({
      code: 'internal',
      provider: 'anthropic',
      message: 'La memoria di questa sessione non c’è più. Riprova: l’agente ripartirà senza ricordare i lavori precedenti.',
    });
  }
  throw agentError('anthropic', failure.text, plan, failure.code);
};

/**
 * Quando riprende una conversazione, Claude comunica token e costo dall'inizio: il lavoro di adesso è la differenza.
 * Se non si sa quanto era già stato contato, vale la somma dei messaggi visti passare.
 */
export function claudeSpent(
  model: string,
  { modelUsage, total_cost_usd }: Pick<SDKResultMessage, 'modelUsage' | 'total_cost_usd'>,
  before: AgentMemory | null,
  seen: Usage,
): { usage: Usage; cost: number; total: Usage } {
  const total = claudeUsage(modelUsage);
  if (!before) return { usage: total, cost: total_cost_usd, total };
  if (before.counted && before.cost !== undefined) {
    const usage = subtractUsage(total, before.counted);
    const cost = total_cost_usd - before.cost;
    if (cost >= 0 && Object.values(usage).every((n) => n >= 0)) return { usage, cost, total };
  }
  return { usage: seen, cost: estimateCost('anthropic', model, seen), total };
}

// ---------- Codex ----------

/** `/bin/zsh -lc 'npm test'` → `npm test` */
export function bareCommand(command: string): string {
  const inner = /^\S*\/(?:ba|z|da|fi)?sh -l?c ([\s\S]+)$/.exec(command)?.[1];
  if (!inner) return command;
  if (/^'[\s\S]*'$/.test(inner)) return inner.slice(1, -1).replaceAll(`'\\''`, "'").replaceAll(`'"'"'`, "'");
  if (/^"[\s\S]*"$/.test(inner)) return inner.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  return inner;
}

export function codexItem(folder: string, i: ThreadItem, finished: boolean): CodeItem | null {
  const status = finished ? 'done' : 'running';
  switch (i.type) {
    case 'agent_message':
      return i.text ? { id: i.id, status, kind: i.phase === 'commentary' ? 'note' : 'text', text: i.text } : null;
    case 'command_execution':
      return {
        id: i.id,
        status: i.status === 'failed' ? 'error' : i.status === 'completed' ? 'done' : status,
        kind: 'command',
        command: bareCommand(i.command),
        output: clip(i.aggregated_output),
      };
    case 'file_change':
      return {
        id: i.id,
        status: i.status === 'failed' ? 'error' : status,
        kind: 'edit',
        files: i.changes.map((c): FileChange => ({ path: shorten(folder, c.path), kind: c.kind })),
      };
    case 'web_search':
      return { id: i.id, status, kind: 'look', text: i.query ? `Cerca sul web “${i.query}”` : 'Cerca sul web' };
    case 'collab_tool_call':
      // Livello Ultra: Codex affida parti del lavoro ad altri agenti.
      if (i.tool !== 'spawn_agent' && i.tool !== 'followup_task') return null;
      return {
        id: i.id,
        status: i.status === 'failed' ? 'error' : status,
        kind: 'look',
        text: `Affida a un altro agente: ${clip((i.prompt ?? '').replace(/\s+/g, ' ').trim(), 200) || 'una parte del lavoro'}`,
      };
    case 'todo_list':
      return { id: i.id, status, kind: 'todo', todos: i.items.map((t) => ({ text: t.text, done: t.completed })) };
    default:
      return null;
  }
}

/** I permessi di serie di Codex, ma senza accesso ai posti dove stanno chiavi e password. */
function codexPermissions(): string {
  // Nel formato di Codex le stringhe si scrivono come in JSON.
  const denied = secretPlaces().map((p) => `${JSON.stringify(p)}="deny"`).join(',');
  const profile = (name: string, base: string, files = '', more = '') => `council-${name}={extends="${base}",filesystem={${denied}${files}}${more}}`;
  // Da solo deve poter installare pacchetti e salvare con Git: servono internet, `.git` e le cartelle dove si tengono i pacchetti scaricati.
  const caches = packageCaches().map((p) => `,${JSON.stringify(p)}="write"`).join('');
  const auto = profile('auto', ':workspace', `${caches},":workspace_roots"={".git"="write"}`, ',network={enabled=true}');
  return `{${profile('read', ':read-only')},${profile('edit', ':workspace')},${auto}}`;
}
/** Con le chiavi API Codex usa una cartella di Council, separata da quella personale dell'utente. */
function codexHome(): string {
  const dir = agentHome('codex');
  writeFileSync(path.join(dir, 'config.toml'), `permissions = ${codexPermissions()}\n`);
  return dir;
}

/** Gli strumenti per comandare altri agenti pesano a ogni passaggio: servono solo al livello Ultra. */
const helpers = (c: CodeConfig) => c.effort === 'ultra';

/** Con l'abbonamento Codex usa l'accesso dell'utente, ma non le sue impostazioni e le app collegate a ChatGPT. */
function codexPlanEvents({ config, granted, files, memory, signal, prompt }: Pick<AgentCall, 'config' | 'granted' | 'files' | 'memory' | 'signal' | 'prompt'>) {
  const args = [
    '--json',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    ...['--cd', config.folder],
    ...['--model', config.model],
    ...setting('model_reasoning_effort', config.effort),
    ...setting('developer_instructions', notes(granted)),
    ...['-c', `permissions=${codexPermissions()}`],
    ...setting('default_permissions', codexAccess(config)),
    ...setting('approval_policy', 'never'),
    ...setting('web_search', 'cached'),
    ...setting('analytics.enabled', false),
    ...setting('skills.include_instructions', false),
    ...(helpers(config) ? [] : setting('agents.enabled', false)),
    ...setting('tool_output_token_limit', OUTPUT_TOKENS),
    ...setting('model_auto_compact_token_limit', COMPACT_AT),
    ...without('apps', 'plugins', 'memories', 'browser_use', 'computer_use', 'in_app_browser', 'tool_suggest', 'skill_mcp_dependency_install'),
    ...(memory ? ['resume'] : []),
    ...(files?.images ?? []).map((p) => `--image=${p}`),
    '--',
    ...(memory ? [memory.id] : []),
    '-',
  ];
  return codexEvents(args, prompt, config.folder, signal);
}

const codexAccess = (c: CodeConfig) => `council-${c.access === 'ask' ? 'edit' : c.access}`;

/** Con le chiavi API si passa dalla libreria ufficiale. */
async function codexKeyEvents(apiKey: string, { config, granted, files, memory, signal, prompt }: AgentCall): Promise<AsyncIterable<ThreadEvent>> {
  const { Codex } = await load(() => import(/* turbopackIgnore: true */ '@openai/codex-sdk'), 'openai');
  const codex = new Codex({
    apiKey,
    baseUrl: process.env.OPENAI_BASE_URL || undefined,
    env: agentEnv({ CODEX_HOME: codexHome() }),
    config: {
      // Niente statistiche d'uso a OpenAI.
      analytics: { enabled: false },
      developer_instructions: notes(granted),
      default_permissions: codexAccess(config),
      ...(!helpers(config) && { agents: { enabled: false } }),
      tool_output_token_limit: OUTPUT_TOKENS,
      model_auto_compact_token_limit: COMPACT_AT,
      shell_environment_policy: { exclude: ['CODEX_API_KEY', 'OPENAI_API_KEY'] },
    },
  });
  const options = {
    workingDirectory: config.folder,
    model: config.model,
    modelReasoningEffort: config.effort as ModelReasoningEffort,
    // Senza `sandboxMode`: valgono i permessi scritti da `codexHome`, che decidono anche se c'è internet.
    approvalPolicy: 'never',
    webSearchMode: 'cached',
    skipGitRepoCheck: true,
  } as const;
  const thread = memory ? codex.resumeThread(memory.id, options) : codex.startThread(options);

  const images = files?.images ?? [];
  const input = [{ type: 'text' as const, text: prompt }, ...images.map((p) => ({ type: 'local_image' as const, path: p }))];
  return (await thread.runStreamed(images.length ? input : prompt, { signal })).events;
}

export const codexAgent: Agent = async (call) => {
  const { config, apiKey, memory, signal, emit, remember, onUsage } = call;
  const plan = apiKey === null;
  let known = memory;
  let searches = 0;
  let failure = '';
  let finished = false;
  // Codex dà il totale della conversazione: il lavoro di adesso è la differenza.
  const spent = (total: Usage): Usage => {
    const more = subtractUsage(total, (known?.id === memory?.id && memory?.counted) || NO_USE);
    return { input: Math.max(0, more.input), cacheRead: Math.max(0, more.cacheRead), cacheWrite: Math.max(0, more.cacheWrite), output: Math.max(0, more.output) };
  };
  let seen: Usage | undefined;
  let size = memory?.size;
  let unwatch = () => {};
  try {
    for await (const ev of plan ? codexPlanEvents(call) : await codexKeyEvents(apiKey, call)) {
      if (ev.type === 'thread.started') {
        known = { id: ev.thread_id, plan, size, at: Date.now(), counted: known?.id === ev.thread_id ? known.counted : undefined };
        remember(known);
        unwatch();
        unwatch = watchCodex(plan ? planMemories()[1] : path.join(agentHome('codex'), 'sessions'), ev.thread_id, (total, now) => {
          seen = total;
          size = now ?? size;
          onUsage?.(spent(total));
        });
      } else if (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') {
        if (ev.type === 'item.completed' && ev.item.type === 'web_search') searches++;
        if (ev.type === 'item.completed' && ev.item.type === 'error' && ev.item.severity !== 'warning') failure = ev.item.message;
        const item = codexItem(config.folder, ev.item, ev.type === 'item.completed');
        if (item) emit({ type: 'item', item });
      } else if (ev.type === 'turn.completed') {
        finished = true;
        unwatch();
        const total = codexUsage(ev.usage);
        const usage = spent(total);
        emit({ type: 'usage', usage, cost: plan ? 0 : estimateCost('openai', config.model, usage) + searches * SEARCH_PRICE });
        if (known) remember({ ...known, counted: total, size, at: Date.now() });
      } else if (ev.type === 'turn.failed') failure = ev.error.message;
      else if (ev.type === 'error') failure = ev.message; // spesso è solo un nuovo tentativo di connessione
    }
  } catch (e) {
    if (signal.aborted) return;
    if (e instanceof CouncilError) throw e;
    // Se il programma si chiude male, il motivo utile è l'ultimo errore comunicato.
    failure ||= e instanceof Error ? e.message : 'errore imprevisto';
    finished = false;
  } finally {
    unwatch();
    // Interrotto a metà: il prossimo lavoro non deve contare di nuovo questi token.
    if (!finished && known && seen) remember({ ...known, counted: seen });
  }
  if (finished || signal.aborted) return;
  if (memory && /no (rollout|thread|session|conversation) found|not found.*(rollout|thread)/i.test(failure)) {
    remember(null);
    throw new CouncilError({
      code: 'internal',
      provider: 'openai',
      message: 'La memoria di questa sessione non c’è più. Riprova: l’agente ripartirà senza ricordare i lavori precedenti.',
    });
  }
  throw agentError('openai', failure || 'risposta incompleta', plan);
};
