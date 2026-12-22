import type { CanUseTool, EffortLevel, HookCallback, PermissionUpdate, SDKAssistantMessageError } from '@anthropic-ai/claude-agent-sdk';
import type { ModelReasoningEffort, ThreadItem } from '@openai/codex-sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { estimateCost } from '@/lib/catalog';
import { SEARCH_PRICE } from '@/lib/bots';
import { clip, type Ask, type CodeConfig, type CodeEvent, type CodeItem, type CodeStep, type FileChange } from '@/lib/code';
import { covers } from '@/lib/split';
import type { ErrorCode, Provider, Usage } from '@/lib/types';
import { dataDir, type AgentMemory } from './db';
import type { AgentFiles } from './files';
import { appError, CouncilError } from './errors';

export interface Answer {
  allow: boolean;
  /** Vale per tutto il lavoro in corso. */
  always?: boolean;
}

export interface AgentCall {
  config: CodeConfig;
  prompt: string;
  /** Copie degli allegati: Claude deve avere accesso alla loro cartella, Codex riceve subito le immagini. */
  files?: Pick<AgentFiles, 'dir' | 'images'>;
  /** Fase del lavoro, se gli agenti sono due. */
  stage?: CodeStep['kind'];
  /** File affidati all'altro agente, che ci sta lavorando adesso. Per Claude il divieto è tecnico, Codex riceve solo l'istruzione. */
  avoid?: string[];
  apiKey: string;
  memory: AgentMemory | null;
  signal: AbortSignal;
  emit: (ev: Exclude<CodeEvent, { type: 'end' | 'ask' }>) => void;
  /** Si ferma finché l'utente non risponde. */
  ask: (ask: Omit<Ask, 'id'>) => Promise<Answer>;
  remember: (memory: AgentMemory | null) => void;
}

/** Svolge un lavoro. Termina quando ha finito, lancia un errore se qualcosa va storto. */
export type Agent = (call: AgentCall) => Promise<void>;

// ---------- In comune ----------

// L'agente riceve solo le variabili che servono: i segreti di Council non devono arrivare
// ai comandi che esegue. Le impostazioni personali di Claude Code e Codex restano fuori.
const PASS =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TERM|TMPDIR|TEMP|TMP|(HTTPS?|NO|ALL)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|SystemRoot|SystemDrive|ComSpec|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramFiles.*|ProgramData|windir|NVM_DIR|VOLTA_HOME|PNPM_HOME|JAVA_HOME|GOPATH|CARGO_HOME|RUSTUP_HOME)$/i;

export function agentEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && PASS.test(k)) env[k] = v;
  return { ...env, ...extra };
}

export const agentsDir = () => path.join(dataDir(), 'agents');

function agentHome(name: string): string {
  const dir = path.join(agentsDir(), name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const NOTE = `Rispondi nella lingua dell'utente. Chi ti scrive può non essere uno sviluppatore: alla fine riassumi in poche righe e con parole semplici cosa hai fatto e cosa resta da fare.`;

/** Chiavi e conversazioni di Council, più i posti dove di solito stanno le password: i comandi non le devono leggere. */
const secretPlaces = () => [
  dataDir(),
  ...['.ssh', '.aws', '.gnupg', '.config/gcloud', '.netrc', '.npmrc', '.docker', '.kube'].map((d) => path.join(/* turbopackIgnore: true */ homedir(), d)),
];

/** Percorso breve per i file della cartella, completo per gli altri. */
const shorten = (folder: string, file: string) => {
  const rel = path.relative(folder, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file || '.';
};

/**
 * I programmi degli agenti sono facoltativi. `turbopackIgnore` li cerca solo quando servono:
 * se mancano, il resto dell'app funziona e qui si spiega come installarli.
 */
async function load<T>(fn: () => Promise<T>, provider: Provider): Promise<T> {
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

/** Il programma riporta l'errore del provider come testo. */
function codeFrom(message: string): ErrorCode {
  const m = message.toLowerCase();
  if (/quota|credit balance|billing/.test(m)) return 'no_credit';
  if (/\b401\b|invalid.{0,3}api.key|incorrect api key|authentication/.test(m)) return 'invalid_key';
  if (/\b403\b|permission_error/.test(m)) return 'forbidden';
  if (/\b404\b|model.{0,20}not.{0,3}(found|exist)|does not have access to model/.test(m)) return 'model_unavailable';
  if (/\b429\b|rate.limit/.test(m)) return 'rate_limit';
  if (/context.{0,10}(window|length)|prompt is too long/.test(m)) return 'too_long';
  if (/stream disconnected|error sending request|connection|network|econn|enotfound/.test(m)) return 'network';
  if (/\b5\d\d\b|overloaded/.test(m)) return 'overloaded';
  return 'internal';
}

function agentError(provider: Provider, message: string, code = codeFrom(message)): CouncilError {
  if (code !== 'internal') return new CouncilError(appError(code, provider, message));
  console.error(message);
  return new CouncilError({ code, provider, message: `L’agente si è fermato: ${message.slice(0, 300) || 'errore imprevisto'}` });
}

// ---------- Claude Agent ----------

const CLAUDE_ERROR: Partial<Record<SDKAssistantMessageError, ErrorCode>> = {
  authentication_failed: 'invalid_key',
  billing_error: 'no_credit',
  rate_limit: 'rate_limit',
  overloaded: 'overloaded',
  server_error: 'overloaded',
  model_not_found: 'model_unavailable',
};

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
  const outside = path.isAbsolute(file) ? ', fuori dalla cartella' : '';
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
      return { title: `Posso modificare questo file${outside}?`, detail: file, diff: clip(proposedDiff(tool, input)) };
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

export const claudeAgent: Agent = async ({ config, prompt, files, avoid = [], apiKey, memory, signal, emit, ask, remember }) => {
  const { query } = await load(() => import(/* turbopackIgnore: true */ '@anthropic-ai/claude-agent-sdk'), 'anthropic');
  const { folder } = config;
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

  try {
    const stream = query({
      prompt,
      options: {
        cwd: folder,
        additionalDirectories: files && [files.dir],
        abortController: abort,
        canUseTool,
        ...(avoid.length && { hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [notMine] }] } }),
        verbatimPrompts: true,
        model: config.model,
        effort: config.effort as EffortLevel, // `codeEfforts` propone solo quelli di Claude
        resume: memory?.id,
        includePartialMessages: true,
        tools: config.access === 'read' ? READ_TOOLS : ALL_TOOLS,
        // 'dontAsk' nega in silenzio ciò che non è già permesso, cioè leggere dentro la cartella.
        permissionMode: ({ read: 'dontAsk', ask: 'default', edit: 'acceptEdits' } as const)[config.access],
        sandbox: {
          enabled: config.access !== 'read',
          // Senza isolamento (es. su Linux senza bubblewrap) ogni comando passa da una richiesta di permesso.
          failIfUnavailable: false,
          autoAllowBashIfSandboxed: config.access === 'edit',
          filesystem: { denyRead: secretPlaces() },
          credentials: { envVars: [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
        },
        // Le chiavi e le conversazioni di Council restano fuori portata anche se la cartella scelta le contiene.
        settings: { permissions: { deny: ['Read', 'Edit'].map((t) => `${t}(/${dataDir()}/**)`) } },
        settingSources: [],
        strictMcpConfig: true,
        skills: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: NOTE + (await projectNotes(folder)) },
        env: agentEnv({
          ANTHROPIC_API_KEY: apiKey,
          ...(process.env.ANTHROPIC_BASE_URL && { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL }),
          CLAUDE_CONFIG_DIR: agentHome('claude'),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        }),
        stderr: (d) => {
          stderr = (stderr + d).slice(-2000);
        },
      },
    });

    for await (const m of stream) {
      if (m.type === 'system' && m.subtype === 'init') remember({ id: m.session_id });
      else if (m.type === 'system' && m.subtype === 'model_refusal_fallback') {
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
        const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
        for (const u of Object.values(m.modelUsage)) {
          usage.input += u.inputTokens;
          usage.cacheRead += u.cacheReadInputTokens;
          usage.cacheWrite += u.cacheCreationInputTokens;
          usage.output += u.outputTokens;
        }
        emit({ type: 'usage', usage, cost: m.total_cost_usd });
        if (m.subtype !== 'success') failure ??= { text: m.errors.join('\n') };
        else if (m.is_error) failure ??= { text: m.result };
        else failure = null; // un errore passeggero, poi superato
      }
    }
  } catch (e) {
    if (signal.aborted) return;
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
  throw agentError('anthropic', failure.text, failure.code);
};

// ---------- Codex ----------

/** `/bin/zsh -lc 'npm test'` → `npm test` */
export function bareCommand(command: string): string {
  const inner = /^\S*\/(?:ba|z|da|fi)?sh -l?c ([\s\S]+)$/.exec(command)?.[1];
  if (!inner) return command;
  if (/^'[\s\S]*'$/.test(inner)) return inner.slice(1, -1).replaceAll(`'\\''`, "'").replaceAll(`'"'"'`, "'");
  if (/^"[\s\S]*"$/.test(inner)) return inner.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  return inner;
}

function codexItem(folder: string, i: ThreadItem, finished: boolean): CodeItem | null {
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
function codexHome(): string {
  const dir = agentHome('codex');
  // Nel formato di Codex le stringhe si scrivono come in JSON.
  const denied = secretPlaces().map((p) => `${JSON.stringify(p)} = "deny"\n`).join('');
  const profile = (name: string, base: string) =>
    `[permissions.council-${name}]\nextends = "${base}"\n[permissions.council-${name}.filesystem]\n${denied}\n`;
  writeFileSync(path.join(dir, 'config.toml'), profile('read', ':read-only') + profile('edit', ':workspace'));
  return dir;
}

export const codexAgent: Agent = async ({ config, prompt, files, stage, apiKey, memory, signal, emit, remember }) => {
  const { Codex } = await load(() => import(/* turbopackIgnore: true */ '@openai/codex-sdk'), 'openai');
  const codex = new Codex({
    apiKey,
    baseUrl: process.env.OPENAI_BASE_URL || undefined,
    env: agentEnv({ CODEX_HOME: codexHome() }),
    config: {
      // Niente statistiche d'uso a OpenAI.
      analytics: { enabled: false },
      developer_instructions: NOTE,
      default_permissions: `council-${config.access === 'read' ? 'read' : 'edit'}`,
      shell_environment_policy: { exclude: ['CODEX_API_KEY', 'OPENAI_API_KEY'] },
    },
  });
  const options = {
    workingDirectory: config.folder,
    model: config.model,
    modelReasoningEffort: config.effort as ModelReasoningEffort,
    // Senza `sandboxMode`: valgono i permessi scritti da `codexHome`, che tengono spenta anche la rete.
    approvalPolicy: 'never',
    webSearchMode: 'cached',
    skipGitRepoCheck: true,
  } as const;
  const thread = memory ? codex.resumeThread(memory.id, options) : codex.startThread(options);

  // Le fasi successive ricordano già le immagini viste nella prima.
  const images = !stage || stage === 'plan' ? (files?.images ?? []) : [];
  const input = [{ type: 'text' as const, text: prompt }, ...images.map((p) => ({ type: 'local_image' as const, path: p }))];

  let known = memory;
  let searches = 0;
  let failure = '';
  let finished = false;
  try {
    const { events } = await thread.runStreamed(images.length ? input : prompt, { signal });
    for await (const ev of events) {
      if (ev.type === 'thread.started') {
        known = { id: ev.thread_id, counted: known?.id === ev.thread_id ? known.counted : undefined };
        remember(known);
      } else if (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') {
        if (ev.type === 'item.completed' && ev.item.type === 'web_search') searches++;
        if (ev.type === 'item.completed' && ev.item.type === 'error' && ev.item.severity !== 'warning') failure = ev.item.message;
        const item = codexItem(config.folder, ev.item, ev.type === 'item.completed');
        if (item) emit({ type: 'item', item });
      } else if (ev.type === 'turn.completed') {
        finished = true;
        // Codex dà il totale della conversazione: il lavoro di adesso è la differenza.
        const u = ev.usage;
        const total: Usage = {
          input: Math.max(0, u.input_tokens - u.cached_input_tokens - u.cache_write_input_tokens),
          cacheRead: u.cached_input_tokens,
          cacheWrite: u.cache_write_input_tokens,
          output: u.output_tokens,
        };
        const before = known?.counted;
        const minus = (k: keyof Usage) => Math.max(0, total[k] - (before?.[k] ?? 0));
        const usage: Usage = {
          input: minus('input'),
          cacheRead: minus('cacheRead'),
          cacheWrite: minus('cacheWrite'),
          output: minus('output'),
        };
        emit({ type: 'usage', usage, cost: estimateCost('openai', config.model, usage) + searches * SEARCH_PRICE });
        if (known) remember({ ...known, counted: total });
      } else if (ev.type === 'turn.failed') failure = ev.error.message;
      else if (ev.type === 'error') failure = ev.message; // spesso è solo un nuovo tentativo di connessione
    }
  } catch (e) {
    if (signal.aborted) return;
    // Se il programma si chiude male, il motivo utile è l'ultimo errore comunicato.
    failure ||= e instanceof Error ? e.message : 'errore imprevisto';
    finished = false;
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
  throw agentError('openai', failure || 'risposta incompleta');
};
