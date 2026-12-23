import type { SDKMessage, SDKPartialAssistantMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { addUsage, NO_USE, subtractUsage, type TokenArea } from '@/lib/tokens';
import type { Provider, Usage } from '@/lib/types';
import { addTokens } from './db';
import { planWork } from './plan-limits';

// Il contatore dei token. Ogni intervento dice quanti ne ha usati finora: qui si salva solo la differenza,
// così i totali crescono mentre i modelli lavorano e restano giusti anche se si interrompe a metà.

export interface Place {
  userId: string;
  area: TokenArea;
  /** Sessione, bot o sessione di Code. */
  ref: string;
  /** Lavora con l'abbonamento: si legge anche quanto ne ha usato. */
  plan?: boolean;
}

const g = globalThis as unknown as { __councilMeter?: Map<string, Record<Provider, number>> };
const working = (g.__councilMeter ??= new Map());

export const workingNow = (userId: string): Record<Provider, number> => working.get(userId) ?? { openai: 0, anthropic: 0 };

const EVERY = 400;

export interface Meter {
  /** Token usati finora da questo intervento. */
  set: (usage: Usage) => void;
  close: () => void;
}

export function openMeter({ userId, area, ref, plan }: Place, provider: Provider): Meter {
  const count = (n: 1 | -1) => {
    const now = workingNow(userId);
    working.set(userId, { ...now, [provider]: now[provider] + n });
  };
  let saved = NO_USE;
  let latest = NO_USE;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    const more = subtractUsage(latest, saved);
    if (!Object.values(more).some(Boolean)) return;
    saved = latest;
    try {
      addTokens({ userId, area, ref, provider }, more);
    } catch (e) {
      console.error(e); // un conteggio mancato non deve fermare il lavoro
    }
  };
  count(1);
  const finished = plan && planWork(provider);
  return {
    set: (usage) => {
      if (closed) return;
      latest = usage;
      timer ??= setTimeout(save, EVERY);
    },
    close: () => {
      if (closed) return;
      closed = true;
      save();
      count(-1);
      if (finished) finished();
    },
  };
}

/** Conta i token di ogni chiamata, in diretta se chi risponde sa farlo. */
export const metered =
  <Q extends { provider: Provider; onUsage?: (u: Usage) => void }, R extends { usage: Usage }>(place: Place, call: (req: Q) => Promise<R>) =>
  async (req: Q): Promise<R> => {
    const meter = openMeter(place, req.provider);
    try {
      const res = await call({
        ...req,
        onUsage: (u) => {
          meter.set(u);
          req.onUsage?.(u);
        },
      });
      meter.set(res.usage);
      return res;
    } finally {
      meter.close();
    }
  };

// ---------- Claude ----------

const sizeOf = (u: Usage) => u.input + u.cacheRead + u.cacheWrite + u.output;

/** Quattro caratteri per token: serve solo mentre Claude scrive, poi arriva il numero vero. */
const CHARS = 4;

/** Il conto finale del programma di Claude, sommando i modelli che ha usato. */
export const claudeUsage = (models: SDKResultMessage['modelUsage']): Usage =>
  Object.values(models).reduce(
    (sum, u) => addUsage(sum, { input: u.inputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens, output: u.outputTokens }),
    NO_USE,
  );

/** Tiene il totale dei token usati da Claude mentre scrive: `read` per i messaggi del programma, `event` per quelli dell'API. */
export function claudeCounter(onUsage?: (u: Usage) => void) {
  let done = NO_USE;
  /** Messaggi in arrivo: uno per chi conduce, uno per ogni eventuale aiutante. */
  const arriving = new Map<string | null, { usage: Usage; written: number }>();
  const total = () => [...arriving.values()].reduce((sum, a) => addUsage(sum, a.usage), done);

  const write = (who: string | null, tokens: number) => {
    const a = arriving.get(who);
    if (!a || !tokens) return;
    a.written += tokens;
    a.usage = { ...a.usage, output: Math.max(a.usage.output, Math.ceil(a.written)) };
    onUsage?.(total());
  };

  const event = (ev: SDKPartialAssistantMessage['event'], who: string | null = null) => {
    if (ev.type === 'content_block_delta') {
      const { delta } = ev;
      write(who, (delta.type === 'text_delta' ? delta.text : delta.type === 'input_json_delta' ? delta.partial_json : '').length / CHARS);
    } else if (ev.type === 'message_start') {
      const before = arriving.get(who);
      if (before) done = addUsage(done, before.usage);
      const u = ev.message.usage;
      const usage = {
        input: u.input_tokens,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
        output: u.output_tokens,
      };
      arriving.set(who, { written: 0, usage });
      onUsage?.(total());
    } else if (ev.type === 'message_delta') {
      const a = arriving.get(who);
      if (!a) return;
      const u = ev.usage;
      // Con le ricerche sul web anche l'ingresso cresce mentre risponde.
      a.usage = {
        input: u.input_tokens ?? a.usage.input,
        cacheRead: u.cache_read_input_tokens ?? a.usage.cacheRead,
        cacheWrite: u.cache_creation_input_tokens ?? a.usage.cacheWrite,
        output: u.output_tokens,
      };
      onUsage?.(total());
    }
  };

  const read = (m: SDKMessage) => {
    if (m.type === 'stream_event') event(m.event, m.parent_tool_use_id);
    else if (m.type === 'system' && m.subtype === 'thinking_tokens') write(null, m.estimated_tokens_delta);
  };
  /** Quanto è lunga la conversazione, all'ultimo messaggio. */
  const size = () => sizeOf(arriving.get(null)?.usage ?? NO_USE);
  return { read, event, total, size };
}

// ---------- Codex ----------

/** Come `openAIUsage`, per il programma di Codex. */
export const codexUsage = (u: { input_tokens: number; cached_input_tokens?: number; cache_write_input_tokens?: number; output_tokens: number }): Usage => ({
  input: Math.max(0, u.input_tokens - (u.cached_input_tokens ?? 0) - (u.cache_write_input_tokens ?? 0)),
  cacheRead: u.cached_input_tokens ?? 0,
  cacheWrite: u.cache_write_input_tokens ?? 0,
  output: u.output_tokens,
});

const TAIL = 512 * 1024;
const LOOK_EVERY = 700;

/**
 * Codex comunica i token solo a lavoro finito, ma li annota man mano nel diario della conversazione.
 * `onTotal` riceve il totale di tutta la conversazione. Restituisce la funzione per smettere.
 */
export function watchCodex(sessions: string, threadId: string, onTotal: (u: Usage, size?: number) => void): () => void {
  let stopped = false;
  let file: string | undefined;
  let at = -1;
  let rest = '';
  let tries = 0;

  const look = async () => {
    if (!file) {
      const names = await readdir(/* turbopackIgnore: true */ sessions, { recursive: true });
      const name = names.find((n) => n.endsWith(`${threadId}.jsonl`));
      if (!name) return ++tries < 20;
      file = path.join(/* turbopackIgnore: true */ sessions, name);
    }
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      // Di una conversazione lunga basta la fine.
      if (at < 0) at = Math.max(0, size - TAIL);
      if (size <= at) return true;
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(size - at), 0, size - at, at);
      at += bytesRead;
      const lines = (rest + buffer.toString('latin1', 0, bytesRead)).split('\n');
      rest = lines.pop()!;
      const last = lines.findLast((l) => l.includes('"type":"token_count"') && l.includes('"total_token_usage"'));
      const info = last && JSON.parse(last).payload?.info;
      const now = info?.last_token_usage;
      if (info?.total_token_usage && !stopped) onTotal(codexUsage(info.total_token_usage), now && now.input_tokens + now.output_tokens);
    } finally {
      await handle.close();
    }
    return true;
  };

  const loop = async () => {
    while (!stopped) {
      // Se il diario cambia formato o non c'è, resta il conteggio finale.
      const again = await look().catch(() => ++tries < 20);
      if (!again) return;
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY).unref());
    }
  };
  void loop();
  return () => {
    stopped = true;
  };
}

