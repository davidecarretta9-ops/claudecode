import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { modelInfo } from '@/lib/catalog';
import type { BotStep, Source } from '@/lib/bots';
import type { Effort, Provider, Usage } from '@/lib/types';
import { RefusalError } from './errors';
import type { Part } from './files';
import { claudeCounter } from './meter';
import { anthropicUsage, claudeContent, claudeEffort, guarded, isDeep, openAIContent, openAIUsage, stepTimeout } from './providers';

export interface BotCall {
  /** Fase del lavoro a due. Serve solo alla demo. */
  stage?: BotStep['kind'];
  provider: Provider;
  model: string;
  effort: Effort;
  system: string;
  messages: { role: 'user' | 'assistant'; content: string; parts?: Part[] }[];
  web: boolean;
  /** Ricerche al massimo, se meno di `MAX_SEARCHES`. */
  searches?: number;
  timezone: string;
  signal: AbortSignal;
  /** Avvisa a ogni ricerca, per mostrare cosa sta facendo il bot. */
  onSearch: (query: string) => void;
  /** Come in `CallRequest`. */
  onUsage?: (usage: Usage) => void;
}

export interface BotCallResult {
  text: string;
  usage: Usage;
  /** Ricerche a pagamento, conteggiate dal provider. */
  paidSearches: number;
  sources: Source[];
  truncated: boolean;
}

/** Come `Caller`, ma per i bot: conversazione libera e ricerca sul web. */
export type BotCaller = (req: BotCall) => Promise<BotCallResult>;

const maxTokens = (e: Effort) => (isDeep(e) ? 64_000 : 16_000);
// Tetto alle ricerche di un singolo lavoro: tiene prevedibile il costo.
export const MAX_SEARCHES = 5;

class Sources {
  private readonly found = new Map<string, Source>();
  add(url: string, title: string | null | undefined) {
    if (/^https?:\/\//i.test(url) && !this.found.has(url)) this.found.set(url, { url, title: title?.trim() || url });
  }
  get list() {
    return [...this.found.values()];
  }
}

async function callOpenAI(apiKey: string, req: BotCall, signal: AbortSignal): Promise<BotCallResult> {
  const client = new OpenAI({ apiKey, timeout: stepTimeout(req.effort) });
  const stream = await client.responses.create(
    {
      model: req.model,
      instructions: req.system,
      input: req.messages.map((m) => ({
        role: m.role,
        content: m.role === 'user' ? openAIContent(m.content, m.parts) : m.content,
      })),
      reasoning: { effort: req.effort },
      max_output_tokens: maxTokens(req.effort),
      store: false,
      stream: true,
      ...(req.web && {
        tools: [
          { type: 'web_search' as const, user_location: { type: 'approximate' as const, timezone: req.timezone } },
        ],
        // Conta anche le pagine aperte, non solo le ricerche.
        max_tool_calls: (req.searches ?? MAX_SEARCHES) * 2,
      }),
    },
    { signal },
  );

  const sources = new Sources();
  let text = '';
  let refusal = '';
  let searches = 0;
  for await (const ev of stream) {
    switch (ev.type) {
      case 'response.output_text.delta':
        text += ev.delta;
        break;
      case 'response.refusal.delta':
        refusal += ev.delta;
        break;
      case 'response.output_item.done':
        if (ev.item.type === 'web_search_call' && ev.item.action?.type === 'search') {
          searches++;
          const { query, queries } = ev.item.action;
          for (const q of queries?.length ? queries : [query]) if (q) req.onSearch(q);
        } else if (ev.item.type === 'message') {
          for (const part of ev.item.content) {
            if (part.type !== 'output_text') continue;
            for (const a of part.annotations) if (a.type === 'url_citation') sources.add(a.url, a.title);
          }
        }
        break;
      case 'response.completed':
      case 'response.incomplete': {
        const truncated = ev.response.incomplete_details?.reason === 'max_output_tokens';
        if (refusal || (ev.type === 'response.incomplete' && !truncated)) throw new RefusalError(refusal);
        return {
          text,
          truncated,
          usage: openAIUsage(ev.response.usage),
          paidSearches: ev.response.tool_usage?.web_search?.num_requests ?? searches,
          sources: sources.list,
        };
      }
      case 'response.failed':
        throw new OpenAI.APIError(undefined, ev.response.error ?? undefined, undefined, undefined);
      case 'error':
        throw new OpenAI.APIError(undefined, ev, ev.message, undefined);
    }
  }
  throw new TypeError('Flusso interrotto prima della fine');
}

async function callAnthropic(apiKey: string, req: BotCall, signal: AbortSignal): Promise<BotCallResult> {
  const client = new Anthropic({ apiKey, timeout: stepTimeout(req.effort) });
  const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => ({
    role: m.role,
    content: claudeContent(m.content, m.parts),
  }));
  const sources = new Sources();
  const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let text = '';
  let paidSearches = 0;
  let container: string | undefined;
  const counter = claudeCounter(req.onUsage);

  // Con le ricerche l'API può mettersi in pausa: si rimanda indietro ciò che ha prodotto e continua da lì.
  for (let resumes = 0; ; resumes++) {
    const stream = client.beta.messages.stream(
      {
        model: req.model,
        max_tokens: maxTokens(req.effort),
        thinking: { type: 'adaptive' },
        output_config: { effort: claudeEffort(req.effort) },
        system: req.system,
        messages,
        ...(container && { container }),
        ...(req.web && {
          tools: [
            {
              type: 'web_search_20260318' as const,
              name: 'web_search' as const,
              max_uses: req.searches ?? MAX_SEARCHES,
              user_location: { type: 'approximate' as const, timezone: req.timezone },
            },
          ],
        }),
        ...(modelInfo('anthropic', req.model)?.serverFallback && {
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default' as const,
        }),
      },
      { signal },
    );
    stream.on('contentBlock', (block) => {
      if (block.type !== 'server_tool_use' || block.name !== 'web_search') return;
      const query = (block.input as { query?: unknown } | null)?.query;
      if (typeof query === 'string' && query) req.onSearch(query);
    });
    stream.on('streamEvent', (ev) => counter.event(ev));
    const msg = await stream.finalMessage();

    const u = anthropicUsage(msg.usage);
    for (const k of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) usage[k] += u[k];
    paidSearches += msg.usage.server_tool_use?.web_search_requests ?? 0;
    for (const b of msg.content) {
      if (b.type !== 'text') continue;
      text += b.text;
      for (const c of b.citations ?? []) if (c.type === 'web_search_result_location') sources.add(c.url, c.title);
    }

    if (msg.stop_reason === 'refusal') throw new RefusalError(msg.stop_details?.explanation ?? '');
    if (msg.stop_reason === 'pause_turn' && resumes < 5) {
      messages.push({ role: 'assistant', content: msg.content });
      container = msg.container?.id ?? container;
      continue;
    }
    return {
      text,
      usage,
      paidSearches,
      sources: sources.list,
      truncated: ['max_tokens', 'model_context_window_exceeded', 'pause_turn'].includes(msg.stop_reason ?? ''),
    };
  }
}

/** Modello reale con la chiave dell'utente. */
export const liveBotCaller =
  (apiKey: string): BotCaller =>
  (req) =>
    guarded(req, req.signal, (signal) =>
      (req.provider === 'openai' ? callOpenAI : callAnthropic)(apiKey, req, signal),
    );
