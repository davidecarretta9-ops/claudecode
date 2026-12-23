import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { modelInfo } from '@/lib/catalog';
import type { Effort, Provider, StepRole, Usage } from '@/lib/types';
import type { Part } from './files';
import { CouncilError, RefusalError, toAppError } from './errors';
import { claudeCounter } from './meter';

/** Una domanda precedente con la sua risposta finale. */
export interface Exchange {
  question: string;
  answer: string;
  parts?: Part[];
}

export interface CallRequest {
  provider: Provider;
  model: string;
  effort: Effort;
  role: StepRole;
  history: Exchange[];
  question: string;
  /** Allegati della domanda. */
  parts?: Part[];
  /** Ciò che si aggiunge alle parole dell'utente per passare un messaggio da un modello all'altro. Vuoto se basta la domanda. */
  instruction: string;
  signal: AbortSignal;
  onText: (text: string) => void;
  /** Token usati finora, per chi sa dirli prima della fine. */
  onUsage?: (usage: Usage) => void;
}

export interface CallResult {
  text: string;
  usage: Usage;
  truncated: boolean;
  servedBy?: string;
}

/** Tutto ciò che sa far parlare un modello: API reali, demo, oppure un finto modello nei test. */
export type Caller = (req: CallRequest) => Promise<CallResult>;

const MAX_OUTPUT_TOKENS = 64_000;
/** Ai due livelli più alti il ragionamento è molto più lungo: servono più tempo e più spazio per la risposta. */
export const isDeep = (e: Effort) => e === 'xhigh' || e === 'max';
export const stepTimeout = (e: Effort) =>
  Number(process.env.COUNCIL_STEP_TIMEOUT_MS) || (isDeep(e) ? 60 : 15) * 60_000;
/** Anthropic non ha un livello "Nessuno": `effortsFor` non lo propone mai. */
export const claudeEffort = (e: Effort) => (e === 'none' ? 'low' : e);

export function openAIUsage(u: OpenAI.Responses.ResponseUsage | undefined | null): Usage {
  const cacheRead = u?.input_tokens_details?.cached_tokens ?? 0;
  const cacheWrite = u?.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    // OpenAI include i token in cache nel totale in ingresso, Anthropic no: qui li allineiamo.
    input: Math.max(0, (u?.input_tokens ?? 0) - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite,
    output: u?.output_tokens ?? 0,
  };
}

export const anthropicUsage = (u: Anthropic.Beta.BetaUsage): Usage => ({
  input: u.input_tokens,
  cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
  output: u.output_tokens,
});

/** Messaggio dell'utente nel formato di OpenAI. Gli allegati vanno prima del testo. */
export const openAIContent = (text: string, parts?: Part[]): string | OpenAI.Responses.ResponseInputMessageContentList =>
  parts?.length
    ? [
        ...parts.map((p): OpenAI.Responses.ResponseInputContent => {
          if (p.type === 'text') return { type: 'input_text', text: p.text };
          if (p.type === 'image') return { type: 'input_image', detail: 'auto', image_url: `data:${p.media};base64,${p.data}` };
          return { type: 'input_file', filename: p.name, file_data: `data:application/pdf;base64,${p.data}` };
        }),
        { type: 'input_text', text },
      ]
    : text;

export const claudeParts = (parts: Part[] = []) =>
  parts.map((p): Anthropic.Beta.BetaContentBlockParam => {
    if (p.type === 'text') return p;
    if (p.type === 'image') return { type: 'image', source: { type: 'base64', media_type: p.media, data: p.data } };
    return { type: 'document', title: p.name, source: { type: 'base64', media_type: 'application/pdf', data: p.data } };
  });
export const claudeContent = (text: string, parts?: Part[]): string | Anthropic.Beta.BetaContentBlockParam[] =>
  parts?.length ? [...claudeParts(parts), { type: 'text', text }] : text;

/** Le parole dell'utente, seguite dal messaggio dell'altro modello se c'è. */
export const asked = (req: Pick<CallRequest, 'question' | 'instruction'>) => [req.question, req.instruction].filter(Boolean).join('\n\n');

// Un aggiornamento sul lavoro non è la risposta finale. Alcuni flussi
// consegnano il testo completo solo nell'evento conclusivo.
export function finalOpenAIText(output: OpenAI.Responses.ResponseOutputItem[] | undefined, streamed: string) {
  const messages = output?.filter((item) => item.type === 'message') ?? [];
  if (!messages.length) return streamed;
  const answers = messages.filter((m) => m.phase === 'final_answer');
  const visible = answers.length ? answers : messages.filter((m) => m.phase !== 'commentary');
  if (!visible.length) return '';
  return visible.flatMap((m) => m.content.filter((part) => part.type === 'output_text').map((part) => part.text)).join('\n') || streamed;
}

async function callOpenAI(apiKey: string, req: CallRequest, signal: AbortSignal): Promise<CallResult> {
  const client = new OpenAI({ apiKey, timeout: stepTimeout(req.effort) });
  const stream = await client.responses.create(
    {
      model: req.model,
      input: [
        ...req.history.flatMap((h) => [
          { role: 'user' as const, content: openAIContent(h.question, h.parts) },
          { role: 'assistant' as const, content: h.answer },
        ]),
        { role: 'user', content: openAIContent(asked(req), req.parts) },
      ],
      reasoning: { effort: req.effort },
      // Senza limite vale il massimo del modello.
      max_output_tokens: isDeep(req.effort) ? undefined : MAX_OUTPUT_TOKENS,
      store: false, // OpenAI non conserva la conversazione
      stream: true,
    },
    { signal },
  );

  let text = '';
  let refusal = '';
  const commentary = new Set<number>();
  for await (const ev of stream) {
    switch (ev.type) {
      case 'response.output_item.added':
        if (ev.item.type === 'message' && ev.item.phase === 'commentary') commentary.add(ev.output_index);
        break;
      case 'response.output_text.delta':
        if (commentary.has(ev.output_index)) break;
        text += ev.delta;
        req.onText(ev.delta);
        break;
      case 'response.refusal.delta':
        refusal += ev.delta;
        break;
      case 'response.completed':
      case 'response.incomplete': {
        const truncated = ev.response.incomplete_details?.reason === 'max_output_tokens';
        if (refusal || (ev.type === 'response.incomplete' && !truncated)) throw new RefusalError(refusal);
        return { text: finalOpenAIText(ev.response.output, text), truncated, usage: openAIUsage(ev.response.usage) };
      }
      case 'response.failed':
        throw new OpenAI.APIError(undefined, ev.response.error ?? undefined, undefined, undefined);
      case 'error':
        throw new OpenAI.APIError(undefined, ev, ev.message, undefined);
    }
  }
  throw new TypeError('Flusso interrotto prima della fine');
}

async function callAnthropic(apiKey: string, req: CallRequest, signal: AbortSignal): Promise<CallResult> {
  const client = new Anthropic({ apiKey, timeout: stepTimeout(req.effort) });
  const stream = client.beta.messages.stream(
    {
      model: req.model,
      max_tokens: isDeep(req.effort) ? 128_000 : MAX_OUTPUT_TOKENS,
      thinking: { type: 'adaptive' },
      output_config: { effort: claudeEffort(req.effort) },
      messages: [
        ...req.history.flatMap((h) => [
          { role: 'user' as const, content: claudeContent(h.question, h.parts) },
          { role: 'assistant' as const, content: h.answer },
        ]),
        {
          role: 'user',
          content: [
            ...claudeParts(req.parts),
            // Le fasi di una stessa domanda condividono tutto fino a qui: la cache fa
            // pagare questa parte circa un ventesimo dalla seconda chiamata in poi.
            { type: 'text', text: req.question, cache_control: { type: 'ephemeral' } },
            ...(req.instruction ? [{ type: 'text' as const, text: req.instruction }] : []),
          ],
        },
      ],
      // Se i filtri di sicurezza bloccano la richiesta, Anthropic la ripete su un altro suo modello.
      ...(modelInfo('anthropic', req.model)?.serverFallback && {
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default' as const,
      }),
    },
    { signal },
  );
  stream.on('text', req.onText);
  const counter = claudeCounter(req.onUsage);
  stream.on('streamEvent', (ev) => counter.event(ev));
  const msg = await stream.finalMessage();

  if (msg.stop_reason === 'refusal') throw new RefusalError(msg.stop_details?.explanation ?? '');
  return {
    text: msg.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
    truncated: msg.stop_reason === 'max_tokens' || msg.stop_reason === 'model_context_window_exceeded',
    usage: anthropicUsage(msg.usage),
    servedBy: msg.model === req.model ? undefined : msg.model,
  };
}

/** Tempo massimo, interruzioni ed errori sono gestiti allo stesso modo per ogni chiamata ai modelli. */
export async function guarded<T extends { text: string }>(
  { provider, effort }: { provider: Provider; effort: Effort },
  outer: AbortSignal,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(stepTimeout(effort));
  const signal = AbortSignal.any([outer, timeout]);
  try {
    const result = await fn(signal);
    if (!result.text.trim()) {
      // Tutto il limite di token è finito nel ragionamento: non c'è nulla da mostrare.
      throw new CouncilError({
        code: 'internal',
        message: 'Il modello non ha prodotto testo. Prova con un livello di sforzo più basso.',
        provider,
      });
    }
    return result;
  } catch (e) {
    if (outer.aborted) throw new CouncilError({ code: 'stopped', message: 'Intervento interrotto.' });
    if (timeout.aborted) throw new CouncilError(toAppError(new OpenAI.APIConnectionTimeoutError(), provider));
    throw new CouncilError(toAppError(e, provider));
  }
}

/** Modelli reali, con le chiavi dell'utente. */
export function liveCaller(keys: Partial<Record<Provider, string>>): Caller {
  return (req) => guarded(req, req.signal, (signal) => {
    const key = keys[req.provider];
    if (!key) throw new CouncilError({ code: 'missing_key', provider: req.provider, message: 'Chiave API mancante.' });
    return (req.provider === 'openai' ? callOpenAI : callAnthropic)(key, req, signal);
  });
}

/**
 * Controlla una chiave chiedendo l'elenco dei modelli: è gratis e non consuma token.
 * Lancia CouncilError se la chiave non è utilizzabile.
 */
export async function verifyKey(provider: Provider, apiKey: string): Promise<void> {
  const options = { apiKey, timeout: 15_000, maxRetries: 1 };
  try {
    if (provider === 'openai') await new OpenAI(options).models.list();
    else await new Anthropic(options).models.list({ limit: 1 });
  } catch (e) {
    const app = toAppError(e, provider);
    // Una chiave OpenAI con permessi limitati può non poter elencare i modelli ma funzionare lo stesso.
    if (provider === 'openai' && app.code === 'forbidden') return;
    throw new CouncilError(app);
  }
}
