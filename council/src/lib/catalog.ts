import type { Effort, Mode, Provider, SessionConfig, Usage } from './types';

export interface ModelInfo {
  id: string;
  name: string;
  hint: string;
  /** Prezzi in dollari per milione di token (dicembre 2026). */
  price: { input: number; cacheRead: number; cacheWrite: number; output: number };
  /** Anthropic: se il modello declina, l'API può ripetere la richiesta su un altro modello. */
  serverFallback?: boolean;
}

/**
 * Unico posto da toccare quando escono modelli nuovi o cambiano i prezzi.
 * Il primo di ogni lista è quello proposto all'inizio.
 */
export const MODELS: Record<Provider, ModelInfo[]> = {
  openai: [
    {
      id: 'gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      hint: 'Il più capace, per i problemi più difficili',
      price: { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40 },
    },
    {
      id: 'gpt-6.2-sol',
      name: 'GPT-6.2 Sol',
      hint: 'Equilibrio tra qualità e costo',
      price: { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 },
    },
    {
      id: 'gpt-6.1-terra',
      name: 'GPT-6.1 Terra',
      hint: 'Rapido ed economico',
      price: { input: 1, cacheRead: 0.05, cacheWrite: 1.25, output: 5 },
    },
    {
      id: 'gpt-6-luna',
      name: 'GPT-6 Luna',
      hint: 'Il più economico, utile per fare prove',
      price: { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
    },
  ],
  anthropic: [
    {
      id: 'claude-opus-5-6',
      name: 'Claude Opus 5.6',
      hint: 'Ragionamento profondo e coding',
      price: { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 },
      serverFallback: true,
    },
    {
      id: 'claude-fable-5-2',
      name: 'Claude Fable 5.2',
      hint: 'Il più capace, per i problemi più difficili',
      price: { input: 8, cacheRead: 0.2, cacheWrite: 10, output: 40 },
      serverFallback: true,
    },
    {
      id: 'claude-sonnet-5-6',
      name: 'Claude Sonnet 5.6',
      hint: 'Equilibrio tra qualità e costo',
      price: { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 },
      serverFallback: true,
    },
    {
      id: 'claude-haiku-5-5',
      name: 'Claude Haiku 5.5',
      hint: 'Il più economico, utile per fare prove',
      price: { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
    },
  ],
};

export const PROVIDERS: Provider[] = ['openai', 'anthropic'];

export const PROVIDER_NAME: Record<Provider, string> = { openai: 'ChatGPT', anthropic: 'Claude' };
export const COMPANY_NAME: Record<Provider, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };

/** I livelli corrispondono a `reasoning.effort` (OpenAI) e `output_config.effort` (Anthropic). */
export const EFFORTS: { id: Effort; label: string }[] = [
  { id: 'low', label: 'Basso' },
  { id: 'medium', label: 'Medio' },
  { id: 'high', label: 'Alto' },
];
export const EFFORT_LABEL: Record<Effort, string> = { low: 'Basso', medium: 'Medio', high: 'Alto' };

export const MODES: { id: Mode; label: string; hint: string }[] = [
  {
    id: 'debate',
    label: 'Dibattito e sintesi',
    hint: 'Ognuno prepara la sua proposta, critica quella dell’altro, poi si scrive una sintesi.',
  },
  {
    id: 'devil',
    label: 'Avvocato del diavolo',
    hint: 'Chi redige la risposta propone una soluzione, l’altro ne cerca i difetti finché non concorda (massimo 3 giri).',
  },
];

export const DEFAULT_CONFIG: SessionConfig = {
  openaiModel: MODELS.openai[0].id,
  openaiEffort: 'high',
  anthropicModel: MODELS.anthropic[0].id,
  anthropicEffort: 'high',
  mode: 'debate',
  writer: 'auto',
};

export function modelInfo(provider: Provider, id: string): ModelInfo | undefined {
  return MODELS[provider].find((m) => m.id === id);
}

/** Nome leggibile; per modelli non più in catalogo mostra l'identificativo. */
export function modelName(provider: Provider, id: string): string {
  return modelInfo(provider, id)?.name ?? id;
}

export function modelOf(config: SessionConfig, provider: Provider): { model: string; effort: Effort } {
  return provider === 'openai'
    ? { model: config.openaiModel, effort: config.openaiEffort }
    : { model: config.anthropicModel, effort: config.anthropicEffort };
}

/** Costo stimato in dollari. */
export function estimateCost(provider: Provider, model: string, u: Usage): number {
  const p = modelInfo(provider, model)?.price;
  if (!p) return 0;
  return (
    (u.input * p.input + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite + u.output * p.output) / 1_000_000
  );
}

/** Controlla una configurazione arrivata dal browser. Restituisce null se non è valida. */
export function parseConfig(raw: unknown): SessionConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const effort = (v: unknown): v is Effort => EFFORTS.some((e) => e.id === v);
  if (typeof c.openaiModel !== 'string' || !modelInfo('openai', c.openaiModel)) return null;
  if (typeof c.anthropicModel !== 'string' || !modelInfo('anthropic', c.anthropicModel)) return null;
  if (!effort(c.openaiEffort) || !effort(c.anthropicEffort)) return null;
  if (c.mode !== 'debate' && c.mode !== 'devil') return null;
  if (c.writer !== 'openai' && c.writer !== 'anthropic' && c.writer !== 'auto') return null;
  return {
    openaiModel: c.openaiModel,
    openaiEffort: c.openaiEffort,
    anthropicModel: c.anthropicModel,
    anthropicEffort: c.anthropicEffort,
    mode: c.mode,
    writer: c.writer,
  };
}
