import type { EffortLevel, HookCallback, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Source } from '@/lib/bots';
import type { Effort, Usage } from '@/lib/types';
import { agentHome } from './agent-env';
import { type BotCaller, type BotCallResult, MAX_SEARCHES } from './bot-providers';
import { load } from './code-agents';
import { CouncilError, RefusalError } from './errors';
import type { Part } from './files';
import { assertPlanSession, CLAUDE_ERROR, claudePlanOptions, codexEvents, planError, setting, without } from './plan-programs';
import { claudeEffort, claudeParts, codexUsage, guarded, type Caller } from './providers';

// Chat e bot con gli abbonamenti. I programmi ufficiali nascono per lavorare sui file: qui ricevono
// una cartella vuota e nessuno strumento, tranne la ricerca sul web quando il bot ne ha bisogno.

interface Message {
  role: 'user' | 'assistant';
  content: string;
  parts?: Part[];
}

interface Talk {
  model: string;
  effort: Effort;
  system: string;
  content: Part[];
  web: boolean;
  signal: AbortSignal;
  onText: (text: string) => void;
  onSearch: (query: string) => void;
}

interface Reply {
  text: string;
  usage: Usage;
  truncated: boolean;
  servedBy?: string;
  /** Pagine trovate con le ricerche. Null se il programma non le comunica. */
  pages: Map<string, string> | null;
}

/** I programmi accettano un solo messaggio: la conversazione precedente ci finisce dentro, con gli allegati al loro posto. */
export function flatten(messages: Message[]): Part[] {
  const out: Part[] = [];
  const add = (p: Part) => {
    const last = out.at(-1);
    if (p.type === 'text' && last?.type === 'text') out[out.length - 1] = { type: 'text', text: `${last.text}\n${p.text}` };
    else out.push(p);
  };
  const past = messages.slice(0, -1);
  const now = messages.at(-1)!;
  if (past.length) {
    add({ type: 'text', text: 'Questa è la conversazione fino a qui.\n<conversazione>' });
    for (const m of past) {
      add({ type: 'text', text: `<turno di="${m.role === 'user' ? 'utente' : 'te'}">` });
      m.parts?.forEach(add);
      add({ type: 'text', text: `${m.content}\n</turno>` });
    }
    add({ type: 'text', text: '</conversazione>\n\nOra rispondi a questo messaggio:' });
  }
  now.parts?.forEach(add);
  add({ type: 'text', text: now.content });
  return out;
}

// ---------- Claude ----------

async function askClaude({ model, effort, system, content, web, signal, onText, onSearch }: Talk): Promise<Reply> {
  const { query } = await load(() => import(/* turbopackIgnore: true */ '@anthropic-ai/claude-agent-sdk'), 'anthropic');
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();

  let searches = 0;
  const count: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || ++searches <= MAX_SEARCHES) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Hai già fatto abbastanza ricerche: rispondi con ciò che hai trovato.',
      },
    };
  };
  async function* message(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: claudeParts(content) as never }, parent_tool_use_id: null };
  }

  const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const pages = new Map<string, string>();
  let text = '';
  let servedBy: string | undefined;
  let stopReason: string | null = null;
  let failure: CouncilError | null = null;
  let stderr = '';
  try {
    const stream = query({
      prompt: message(),
      options: {
        ...claudePlanOptions(),
        cwd: agentHome('chat'),
        abortController: abort,
        model,
        effort: claudeEffort(effort) as EffortLevel,
        systemPrompt: system,
        tools: web ? ['WebSearch'] : [],
        allowedTools: web ? ['WebSearch'] : [],
        ...(web && { hooks: { PreToolUse: [{ hooks: [count] }] } }),
        permissionMode: 'dontAsk',
        settingSources: [],
        strictMcpConfig: true,
        skills: [],
        persistSession: false,
        includePartialMessages: true,
        stderr: (d) => {
          stderr = (stderr + d).slice(-2000);
        },
      },
    });
    for await (const m of stream) {
      if (m.type === 'system' && m.subtype === 'init') assertPlanSession(m.apiKeySource);
      else if (m.type === 'system' && m.subtype === 'model_refusal_fallback') servedBy = m.fallback_model;
      else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
        if (m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') onText(m.event.delta.text);
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        const said = m.message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        if (m.error) failure = planError('anthropic', said, CLAUDE_ERROR[m.error]);
        else text += said;
        for (const b of m.message.content) {
          const q = b.type === 'tool_use' && b.name === 'WebSearch' && (b.input as { query?: unknown }).query;
          if (typeof q === 'string' && q) onSearch(q);
        }
      } else if (m.type === 'user' && !m.parent_tool_use_id) {
        const { results } = (m.tool_use_result ?? {}) as { results?: ({ content?: { title: string; url: string }[] } | string)[] };
        for (const r of Array.isArray(results) ? results : []) {
          if (typeof r === 'object') for (const p of r.content ?? []) pages.set(p.url, p.title);
        }
      } else if (m.type === 'result') {
        for (const u of Object.values(m.modelUsage)) {
          usage.input += u.inputTokens;
          usage.cacheRead += u.cacheReadInputTokens;
          usage.cacheWrite += u.cacheCreationInputTokens;
          usage.output += u.outputTokens;
        }
        stopReason = m.stop_reason;
        if (m.subtype !== 'success') failure ??= planError('anthropic', m.errors.join('\n'));
        else if (m.is_error) failure ??= planError('anthropic', m.result);
        else failure = null; // un errore passeggero, poi superato
      }
    }
  } catch (e) {
    if (signal.aborted || e instanceof CouncilError) throw e;
    failure ??= planError('anthropic', `${e instanceof Error ? e.message : ''} ${stderr}`);
  } finally {
    signal.removeEventListener('abort', stop);
  }
  signal.throwIfAborted();
  if (stopReason === 'refusal') throw new RefusalError();
  if (failure) throw failure;
  return { text, usage, pages, servedBy, truncated: stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded' };
}

// ---------- ChatGPT ----------

const CHAT_ONLY =
  'Qui non stai lavorando su un progetto: non ci sono file o comandi da usare, e nessuno può rispondere a domande mentre lavori. Scrivi direttamente la risposta completa, seguendo queste istruzioni al posto delle abitudini da programmatore.';

/** Codex riceve testo e immagini. Dei PDF legge solo il testo. */
async function forCodex(content: Part[], dir: string): Promise<{ prompt: string; images: string[] }> {
  const images: string[] = [];
  const text: string[] = [];
  for (const p of content) {
    if (p.type === 'text') text.push(p.text);
    else if (p.type === 'image') {
      const file = path.join(/* turbopackIgnore: true */ dir, `${images.length + 1}.${p.media.slice(6).replace('jpeg', 'jpg')}`);
      writeFileSync(file, Buffer.from(p.data, 'base64'), { mode: 0o600 });
      images.push(file);
      text.push(`[Qui va l’immagine numero ${images.length} fra quelle ricevute]`);
    } else text.push(await pdfText(p.data));
  }
  return { prompt: text.join('\n'), images };
}

const MAX_PDF = 400_000;

export async function pdfText(data: string): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pages = (await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(data, 'base64'))))).text;
    const text = pages.map((t, i) => (t.trim() ? `# Pagina ${i + 1}\n${t.trim()}` : '')).filter(Boolean).join('\n\n');
    if (text) {
      const cut = text.length > MAX_PDF ? `${text.slice(0, MAX_PDF)}\n(Il documento continua, ma è troppo lungo.)` : text;
      return `Del PDF hai solo il testo, senza figure e impaginazione:\n<contenuto>\n${cut.replaceAll('</contenuto>', '<\\/contenuto>')}\n</contenuto>`;
    }
  } catch (e) {
    console.error(e);
  }
  return '(Non riesci a leggere questo PDF: non contiene testo, forse è una scansione. Se è importante per la risposta, dillo.)';
}

async function askCodex({ model, effort, system, content, web, signal, onText, onSearch }: Talk): Promise<Reply> {
  const dir = mkdtempSync(path.join(/* turbopackIgnore: true */ tmpdir(), 'council-chat-'));
  try {
    const { prompt, images } = await forCodex(content, dir);
    const args = [
      '--json',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--no-subagents',
      ...['--sandbox', 'read-only'],
      ...['--model', model],
      // In Codex il livello "Nessuno" non esiste.
      ...setting('model_reasoning_effort', effort === 'none' ? 'low' : effort),
      ...setting('developer_instructions', `${CHAT_ONLY}\n\n${system}`),
      ...setting('approval_policy', 'never'),
      ...setting('web_search', web ? 'live' : 'disabled'),
      ...setting('analytics.enabled', false),
      ...setting('project_doc_max_bytes', 0),
      ...setting('skills.include_instructions', false),
      ...without('shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'multi_agent', 'goals', 'memories', 'image_generation', 'view_image'),
      ...without('browser_use', 'computer_use', 'in_app_browser', 'tool_suggest', 'sleep_tool', 'skill_mcp_dependency_install'),
      ...images.map((p) => `--image=${p}`),
      '-',
    ];
    let text = '';
    let usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let failure = '';
    let finished = false;
    try {
      for await (const ev of codexEvents(args, prompt, agentHome('chat'), signal)) {
        if (ev.type === 'item.completed') {
          if (ev.item.type === 'agent_message' && ev.item.phase !== 'commentary') text = ev.item.text;
          else if (ev.item.type === 'web_search' && ev.item.query) onSearch(ev.item.query);
          else if (ev.item.type === 'error' && ev.item.severity !== 'warning') failure = ev.item.message;
        } else if (ev.type === 'turn.completed') {
          finished = true;
          usage = codexUsage(ev.usage);
        } else if (ev.type === 'turn.failed') failure = ev.error.message;
        else if (ev.type === 'error') failure = ev.message; // spesso è solo un nuovo tentativo di connessione
      }
    } catch (e) {
      if (signal.aborted || e instanceof CouncilError) throw e;
      failure ||= e instanceof Error ? e.message : '';
      finished = false;
    }
    signal.throwIfAborted();
    if (!finished) throw planError('openai', failure);
    // Codex consegna la risposta tutta insieme.
    onText(text);
    return { text, usage, truncated: false, pages: null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- Chat e bot ----------

const talk = { openai: askCodex, anthropic: askClaude };

/** Come `liveCaller`, ma con gli abbonamenti. */
export const planCaller: Caller = (req) =>
  guarded(req, req.signal, async (signal) => {
    const { text, usage, truncated, servedBy } = await talk[req.provider]({
      ...req,
      signal,
      web: false,
      content: flatten([
        ...req.history.flatMap((h): Message[] => [
          { role: 'user', content: h.question, parts: h.parts },
          { role: 'assistant', content: h.answer },
        ]),
        { role: 'user', content: `${req.question}\n\n${req.instruction}`, parts: req.parts },
      ]),
      onSearch: () => {},
    });
    return { text, usage, truncated, servedBy };
  });

const ASK_SOURCES = `

Se hai cercato sul web, chiudi la risposta con le pagine che hai usato davvero, una per riga, fuori da ogni altro blocco:
<fonti>
Titolo della pagina | https://indirizzo
</fonti>`;

/** Separa le fonti dal testo. `pages`, se c'è, sono le sole pagine che il modello può aver visto. */
export function takeSources(raw: string, pages: Reply['pages']): { text: string; sources: Source[] } {
  const found = new Map<string, Source>();
  const text = raw.replace(/\n*<fonti>([\s\S]*?)(?:<\/fonti>|$)/g, (_, list: string) => {
    for (const line of list.split('\n')) {
      const url = /https?:\/\/[^\s|<>)\]]+/.exec(line)?.[0];
      if (!url || (pages && !pages.has(url))) continue;
      const title = line.split('|')[0].replace(/^[-*\s]+/, '').trim();
      found.set(url, { url, title: pages?.get(url) || (title.startsWith('http') ? url : title) || url });
    }
    return '';
  });
  return { text: text.trim(), sources: [...found.values()] };
}

/** Come `liveBotCaller`, ma con gli abbonamenti. */
export const planBotCaller: BotCaller = (req) =>
  guarded(req, req.signal, async (signal): Promise<BotCallResult> => {
    const { text, usage, truncated, pages } = await talk[req.provider]({
      ...req,
      signal,
      system: req.web ? req.system + ASK_SOURCES : req.system,
      content: flatten(req.messages),
      onText: () => {},
    });
    return { ...takeSources(text, pages), usage, truncated, paidSearches: 0 };
  });
