import type { Attachment } from './attachments';
// Tipi condivisi tra server e interfaccia.

import type { Look } from './look';
import type { Social } from './social';
import type { Split } from './split';

export type Provider = 'openai' | 'anthropic';
export type Effort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** Livelli che esistono solo dentro Codex. */
export type CodeEffort = Effort | 'ultra' | 'persistent';
export type Mode = 'split' | 'debate' | 'devil';
export type Writer = Provider | 'auto';

export interface SessionConfig {
  openaiModel: string;
  openaiEffort: Effort;
  anthropicModel: string;
  anthropicEffort: Effort;
  mode: Mode;
  writer: Writer;
}

/** Token conteggiati da un singolo intervento. `input` esclude la parte letta/scritta in cache. */
export interface Usage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** Ruolo dell'intervento: determina il titolo mostrato nella tavola rotonda. */
export type StepRole =
  | 'analysis' // fase 1: proposta indipendente
  | 'criteria' // fase 1, avvocato del diavolo: criteri e trappole, senza vedere la proposta
  | 'critique' // fase 2: critica della proposta altrui
  | 'review' // fase 2, avvocato del diavolo: verdetto
  | 'revision' // fase 2, avvocato del diavolo: proposta corretta
  | 'quick' // non si usa più: resta per leggere le conversazioni salvate
  | 'split' // fase 1, lavoro diviso: piano comune con le parti di ognuno
  | 'agree' // fase 1, lavoro diviso: l'altro lo approva o chiede modifiche
  | 'part' // fase 2, lavoro diviso: la parte di uno dei due
  | 'check' // fase 2, lavoro diviso: controllo della parte altrui
  | 'synthesis'; // fase 3

export type ErrorCode =
  | 'missing_key'
  | 'invalid_key'
  | 'forbidden'
  | 'no_credit'
  | 'model_unavailable'
  | 'rate_limit'
  | 'timeout'
  | 'overloaded'
  | 'network'
  | 'refusal'
  | 'too_long'
  | 'bad_request'
  | 'stopped'
  | 'internal';

export interface AppError {
  code: ErrorCode;
  message: string;
  provider?: Provider;
}

export interface Step {
  id: string;
  phase: 1 | 2 | 3;
  role: StepRole;
  provider: Provider;
  model: string;
  effort: Effort;
  status: 'running' | 'done' | 'error';
  text: string;
  startedAt: number;
  ms?: number;
  /** Cresce mentre lavora, se chi risponde lo comunica. */
  usage?: Usage;
  /** Token, circa, di ciò che l'altro ha scritto e delle istruzioni per lavorare in due: fanno parte dell'ingresso. */
  talk?: number;
  cost?: number;
  /** Il piano comune, oppure ciò che spetta a chi scrive la sua parte. */
  split?: Split;
  /** Nessuno l'ha scritta da capo: è fatta delle due parti, una dopo l'altra. */
  joined?: true;
  /** Solo per role = 'review' e 'agree'. */
  agrees?: boolean;
  /** La risposta ha raggiunto il limite di lunghezza. */
  truncated?: boolean;
  /** Modello che ha risposto davvero, se diverso da quello scelto. */
  servedBy?: string;
  error?: AppError;
}

export interface Turn {
  id: string;
  chatId: string;
  /** Vuota se ci sono solo allegati. */
  question: string;
  attachments?: Attachment[];
  config: SessionConfig;
  demo: boolean;
  /** Svolta con gli abbonamenti: non ha un costo a consumo. */
  plan?: boolean;
  status: 'running' | 'done' | 'error' | 'stopped';
  steps: Step[];
  /** Chi redige la risposta finale e perché. */
  writer?: { provider: Provider; reason: string };
  /** Avvisi per l'utente, ad esempio quando un modello non ha risposto. */
  notices: string[];
  error?: AppError;
  createdAt: number;
  ms?: number;
}

export interface ChatSummary {
  id: string;
  title: string;
  config: SessionConfig;
  createdAt: number;
  updatedAt: number;
}

export interface KeyInfo {
  last4: string;
  updatedAt: number;
}

/** Come si usano i modelli: con gli abbonamenti ChatGPT e Claude, oppure con le chiavi API. */
export type Source = 'plan' | 'api';

export interface User {
  email: string;
  demo: boolean;
  onboarded: boolean;
  showMetrics: boolean;
  look: Look;
  source: Source;
  /** Gli abbonamenti sono personali: può usarli solo il proprietario di Council. */
  canPlan: boolean;
  /** Gli abbonamenti sono accesi, ma per un altro account: va spiegato, altrimenti sembra che manchino. */
  planElsewhere: boolean;
  keys: Record<Provider, KeyInfo | null>;
  /** Falso per chi si è registrato con Google o GitHub. */
  hasPassword: boolean;
  /** Accessi esterni collegati. */
  socials: Social[];
}

/** Eventi inviati dal server mentre i modelli lavorano. */
export type TurnEvent =
  | { type: 'step_start'; step: Step }
  | { type: 'delta'; id: string; text: string }
  | { type: 'usage'; id: string; usage: Usage }
  | { type: 'step_done'; id: string; patch: Partial<Step> }
  | { type: 'step_error'; id: string; error: AppError; ms: number; usage?: Usage; cost?: number }
  | { type: 'writer'; writer: NonNullable<Turn['writer']> }
  | { type: 'notice'; text: string }
  | { type: 'end'; status: Exclude<Turn['status'], 'running'>; error?: AppError; ms: number };
