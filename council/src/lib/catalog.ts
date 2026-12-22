import type { CodeEffort, Effort, Mode, Provider, SessionConfig, Usage } from './types';

export interface ModelInfo {
  id: string;
  name: string;
  hint: string;
  /** Prezzi in dollari per milione di token (dicembre 2026). */
  price: { input: number; cacheRead: number; cacheWrite: number; output: number };
  /** Livelli di sforzo accettati dal modello, dal più basso. */
  efforts: Effort[];
  /** Livelli in più quando il modello guida Codex. */
  codexEfforts?: CodeEffort[];
  /** Anthropic: se il modello declina, l'API può ripetere la richiesta su un altro modello. */
  serverFallback?: boolean;
  /** Il modello equilibrato: lo usa anche chi controlla il lavoro di un altro. */
  balanced?: true;
}

// Valori diversi da questi fanno fallire la richiesta: vanno controllati per ogni modello nuovo.
const LEVELS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const LEVELS_AND_NONE: Effort[] = ['none', ...LEVELS];

/**
 * Unico posto da toccare quando escono modelli nuovi o cambiano i prezzi.
 * All'inizio si propongono quelli equilibrati (`balanced`).
 */
export const MODELS: Record<Provider, ModelInfo[]> = {
  openai: [
    {
      id: 'gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      hint: 'Il più capace, per i problemi più difficili',
      price: { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40 },
      efforts: LEVELS,
      codexEfforts: ['ultra', 'persistent'],
    },
    {
      id: 'gpt-6.2-sol',
      name: 'GPT-6.2 Sol',
      hint: 'Equilibrio tra qualità e costo',
      price: { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 },
      efforts: LEVELS,
      codexEfforts: ['ultra'],
      balanced: true,
    },
    {
      id: 'gpt-6.1-terra',
      name: 'GPT-6.1 Terra',
      hint: 'Rapido ed economico',
      price: { input: 1, cacheRead: 0.05, cacheWrite: 1.25, output: 5 },
      efforts: LEVELS_AND_NONE,
      codexEfforts: ['ultra'],
    },
    {
      id: 'gpt-6-luna',
      name: 'GPT-6 Luna',
      hint: 'Il più economico, utile per fare prove',
      price: { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
      efforts: LEVELS_AND_NONE,
    },
  ],
  anthropic: [
    {
      id: 'claude-opus-5-6',
      name: 'Claude Opus 5.6',
      hint: 'Ragionamento profondo e coding',
      price: { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 },
      efforts: LEVELS,
      serverFallback: true,
    },
    {
      id: 'claude-fable-5-2',
      name: 'Claude Fable 5.2',
      hint: 'Il più capace, per i problemi più difficili',
      price: { input: 8, cacheRead: 0.2, cacheWrite: 10, output: 40 },
      efforts: LEVELS,
      serverFallback: true,
    },
    {
      id: 'claude-sonnet-5-6',
      name: 'Claude Sonnet 5.6',
      hint: 'Equilibrio tra qualità e costo',
      price: { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 },
      efforts: LEVELS,
      serverFallback: true,
      balanced: true,
    },
    {
      id: 'claude-haiku-5-5',
      name: 'Claude Haiku 5.5',
      hint: 'Il più economico, utile per fare prove',
      price: { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5 },
      efforts: LEVELS,
    },
  ],
};

export const PROVIDERS: Provider[] = ['openai', 'anthropic'];

export const PROVIDER_NAME: Record<Provider, string> = { openai: 'ChatGPT', anthropic: 'Claude' };
export const otherProvider = (p: Provider): Provider => (p === 'openai' ? 'anthropic' : 'openai');
export const COMPANY_NAME: Record<Provider, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };

/** I livelli corrispondono a `reasoning.effort` (OpenAI) e `output_config.effort` (Anthropic). */
export const EFFORT_LABEL: Record<CodeEffort, string> = {
  none: 'Nessuno',
  low: 'Basso',
  medium: 'Medio',
  high: 'Alto',
  xhigh: 'Molto alto',
  max: 'Massimo',
  ultra: 'Ultra',
  persistent: 'Continuo',
};
export const EFFORT_HINT: Record<CodeEffort, string> = {
  none: 'Risponde subito, senza ragionare.',
  low: 'Veloce ed economico.',
  medium: 'Equilibrio tra qualità, tempi e costi.',
  high: 'Ragiona a fondo sui problemi difficili.',
  xhigh: 'Ragiona ancora più a fondo. Può metterci molti minuti.',
  max: 'Per i problemi più difficili. È lento e costa molto di più.',
  ultra: 'Divide il lavoro tra più agenti. Può costare molto.',
  persistent: 'Lavora a lungo da solo. Può costare molto: tienilo d’occhio.',
};

/** Lo sforzo dentro una frase. */
export const effortText = (e: CodeEffort) => (e === 'none' ? 'senza ragionare' : `sforzo ${EFFORT_LABEL[e].toLowerCase()}`);

export const effortsFor = (provider: Provider, model: string): Effort[] => modelInfo(provider, model)?.efforts ?? LEVELS;

/** Cambiando modello, un livello che non esiste più diventa quello più vicino. */
export function fitEffort<E extends CodeEffort>(efforts: E[], effort: CodeEffort): E {
  return efforts.find((e) => e === effort) ?? (effort === 'none' ? efforts[0] : efforts.find((e) => e === 'max')!);
}

/** Per i passaggi brevi (organizzare, controllare) uno sforzo più alto costerebbe senza un vantaggio. */
export const lightEffort = <E extends CodeEffort>(e: E, most: 'low' | 'medium' = 'low'): E | 'low' | 'medium' =>
  e === 'none' || e === 'low' ? e : most;

const balanced = (p: Provider) => MODELS[p].find((m) => m.balanced)!;

/** Chi controlla un lavoro già fatto usa il modello equilibrato, se quello scelto costa di più. */
export function lightModel(provider: Provider, id: string): string {
  const light = balanced(provider);
  return (modelInfo(provider, id)?.price.output ?? 0) > light.price.output ? light.id : id;
}

/**
 * Il modello più leggero, che prova per primo: se basta, si spende una ventesima parte.
 * Null se quello scelto è già così, o se con uno sforzo alto l'utente ha chiesto il massimo.
 */
export function quickModel(provider: Provider, id: string, effort: CodeEffort): string | null {
  const lightest = MODELS[provider].reduce((a, b) => (b.price.output < a.price.output ? b : a));
  const deep = !['none', 'low', 'medium'].includes(effort);
  return deep || (modelInfo(provider, id)?.price.output ?? 0) <= lightest.price.output ? null : lightest.id;
}

/** Una sessione nuova riprende le scelte dell'ultima, ma i modelli e gli sforzi più costosi si scelgono ogni volta. */
export const thrifty = (c: SessionConfig): SessionConfig => ({
  ...c,
  openaiModel: lightModel('openai', c.openaiModel),
  openaiEffort: lightEffort(c.openaiEffort),
  anthropicModel: lightModel('anthropic', c.anthropicModel),
  anthropicEffort: lightEffort(c.anthropicEffort),
  mode: 'split',
});

/** Quanto consuma un modello rispetto a quello equilibrato, in base al prezzo: gli abbonamenti non danno un numero esatto. */
export function consumption({ price }: ModelInfo, provider: Provider): string {
  const times = price.output / balanced(provider).price.output;
  return times === 1 ? 'consumo normale' : times > 1 ? `consuma ${times} volte tanto` : times >= 0.5 ? 'consuma la metà' : 'consuma pochissimo';
}

export const MODES: { id: Mode; label: string; hint: string }[] = [
  {
    id: 'split',
    label: 'Lavoro diviso',
    hint: 'Il più economico. Alle domande facili risponde il modello più leggero, alle altre quelli scelti qui sopra. Con sforzo Alto rispondono sempre loro.',
  },
  {
    id: 'debate',
    label: 'Dibattito e sintesi',
    hint: 'Ognuno prepara la sua proposta, critica quella dell’altro, poi si scrive una sintesi. Consuma molto di più.',
  },
  {
    id: 'devil',
    label: 'Avvocato del diavolo',
    hint: 'Chi redige la risposta propone una soluzione, l’altro ne cerca i difetti finché non concorda (massimo 2 giri). Consuma molto di più.',
  },
];

export const DEFAULT_CONFIG: SessionConfig = {
  openaiModel: balanced('openai').id,
  openaiEffort: 'low',
  anthropicModel: balanced('anthropic').id,
  anthropicEffort: 'low',
  mode: 'split',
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
  const effort = (v: unknown, p: Provider, model: string): v is Effort => effortsFor(p, model).some((e) => e === v);
  if (typeof c.openaiModel !== 'string' || !modelInfo('openai', c.openaiModel)) return null;
  if (typeof c.anthropicModel !== 'string' || !modelInfo('anthropic', c.anthropicModel)) return null;
  if (!effort(c.openaiEffort, 'openai', c.openaiModel)) return null;
  if (!effort(c.anthropicEffort, 'anthropic', c.anthropicModel)) return null;
  const mode = MODES.find((m) => m.id === c.mode)?.id;
  if (!mode) return null;
  if (c.writer !== 'openai' && c.writer !== 'anthropic' && c.writer !== 'auto') return null;
  return {
    openaiModel: c.openaiModel,
    openaiEffort: c.openaiEffort,
    anthropicModel: c.anthropicModel,
    anthropicEffort: c.anthropicEffort,
    mode,
    writer: c.writer,
  };
}
