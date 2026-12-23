// Modalità Code: Claude Agent, Codex o entrambi insieme lavorano su una cartella del computer.

import type { Attachment } from './attachments';
import { modelInfo, otherProvider } from './catalog';
import type { Split } from './split';
import type { AppError, CodeEffort, Provider, Usage } from './types';

/** Nome dell'agente. Le regole di Anthropic non permettono di chiamare "Claude Code" una funzione di un'altra app. */
export const AGENT_NAME: Record<Provider, string> = { openai: 'Codex', anthropic: 'Claude Agent' };
export const AGENT_HINT: Record<Provider, string> = {
  openai: 'L’agente di OpenAI per il codice',
  anthropic: 'Lo stesso motore di Claude Code',
};
/** Punto di partenza: gli agenti fanno molti passaggi, si propone il modello che bilancia qualità e costo. */
export const AGENT_MODEL: Record<Provider, string> = { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-6' };

/** Cosa può fare l'agente nella cartella. */
export type Access = 'read' | 'ask' | 'edit' | 'auto';
export const ACCESS: { id: Access; label: string; hint: Record<Provider, string>; /** Se lavorano in due. */ together: string }[] = [
  {
    id: 'read',
    label: 'Solo lettura',
    hint: {
      anthropic: 'Legge i file e risponde. Non modifica nulla e non esegue comandi.',
      openai: 'Legge i file e risponde. Può eseguire comandi, che però non possono modificare nulla.',
    },
    together: 'Leggono i file e Codex risponde. Non modificano nulla.',
  },
  {
    id: 'ask',
    label: 'Chiede prima',
    hint: { anthropic: 'Ti chiede il permesso prima di modificare un file o eseguire un comando.', openai: '' },
    together: 'Codex ti chiede il permesso una volta, per tutto il lavoro. Se rifiuti lavora Claude Agent, che chiede a ogni modifica o comando.',
  },
  {
    id: 'edit',
    label: 'Modifica da solo',
    hint: {
      anthropic: 'Modifica i file della cartella ed esegue comandi isolati. Ti chiede il permesso per tutto il resto.',
      openai: 'Modifica i file della cartella ed esegue comandi isolati e senza internet. Il resto gli è vietato.',
    },
    together: 'Codex modifica i file della cartella ed esegue comandi isolati e senza internet. Il resto gli è vietato.',
  },
  {
    id: 'auto',
    label: 'Fa tutto da solo',
    hint: {
      anthropic: 'Non ti chiede mai il permesso. Ogni comando è già approvato, anche con internet o fuori dalla cartella.',
      openai: 'Non ti chiede mai il permesso. Ogni comando è già approvato, anche con internet. Scrive solo in questa cartella.',
    },
    together: 'Non ti chiedono mai il permesso. Ogni comando è già approvato, anche con internet. Codex scrive solo in questa cartella.',
  },
];
/** Codex, usato da un'altra app, non può fermarsi a chiedere: o può fare una cosa, o gli è vietata. */
export const accessFor = (p: Provider) => ACCESS.filter((a) => p === 'anthropic' || a.id !== 'ask');

/** Codex non offre "Nessuno", ma ha livelli tutti suoi. */
export function codeEfforts(provider: Provider, model: string): CodeEffort[] {
  const m = modelInfo(provider, model);
  return m ? [...m.efforts.filter((e) => e !== 'none'), ...(m.codexEfforts ?? [])] : [];
}

export interface CodeConfig {
  /** L'agente che lavora. Se sono in due è solo il primo dei due: Claude decide e Codex lavora comunque. */
  provider: Provider;
  /** Percorso completo della cartella. Nel cloud è il repository: `proprietario/nome`. */
  folder: string;
  /** Presente se si lavora nel cloud, con gli abbonamenti. Lì modello e sforzo si scelgono sui siti di Claude e ChatGPT. */
  cloud?: {
    /** Ramo da cui partire. */
    base: string;
    /** Ambiente di Codex da usare. */
    env?: string;
  };
  model: string;
  effort: CodeEffort;
  access: Access;
  /** Presente se lavorano insieme: modello e sforzo dell'altro agente. */
  partner?: { model: string; effort: CodeEffort };
}

/** La configurazione di uno solo dei due. */
export function soloConfig({ partner, ...config }: CodeConfig, provider: Provider): CodeConfig {
  return provider === config.provider || !partner ? config : { ...config, ...partner, provider };
}

/** Chi lavora, in breve. */
export const crewName = (c: CodeConfig) => (c.partner ? 'Claude e Codex' : AGENT_NAME[c.provider]);

export interface CodeSession {
  id: string;
  title: string;
  config: CodeConfig;
  createdAt: number;
  updatedAt: number;
}

export interface CodeSessionSummary extends CodeSession {
  /** Lavoro in corso, se c'è. */
  runningId?: string;
  /** L'agente aspetta un permesso. */
  asking?: boolean;
}

export type ItemStatus = 'running' | 'done' | 'error';

export interface FileChange {
  path: string;
  kind: 'add' | 'update' | 'delete';
  /** Righe con +, - o spazio davanti. Codex comunica solo quali file ha toccato. */
  diff?: string;
}

/** Un passaggio del lavoro. */
export type CodeItem = { id: string; status: ItemStatus; /** Intervento di cui fa parte. Manca nel lavoro di un agente solo. */ step?: string } & (
  | { kind: 'text'; text: string }
  /** Aggiornamento breve scritto tra un'azione e l'altra. */
  | { kind: 'note'; text: string }
  | { kind: 'command'; command: string; output: string }
  | { kind: 'edit'; files: FileChange[]; problem?: string }
  /** Lettura o ricerca: una riga basta. */
  | { kind: 'look'; text: string; /** Pagina da aprire per saperne di più. */ url?: string }
  | { kind: 'todo'; todos: { text: string; done: boolean }[] }
);

/** Un intervento, se gli agenti sono due. */
export interface CodeStep {
  id: string;
  kind:
    | 'brief' // le indicazioni di Claude (nei lavori più vecchi, chi fa cosa)
    | 'plan' // metà di una risposta (nei lavori più vecchi, un parere o il piano di ognuno)
    | 'split' // nuova divisione, se l'altro ha chiesto modifiche
    | 'agree' // l'altro lo approva o chiede modifiche
    | 'work'
    | 'join' // unisce le due parti
    | 'answer'
    | 'review'
    | 'fix';
  provider: Provider;
  model: string;
  effort: CodeEffort;
  status: ItemStatus;
  /** Come si dividono il lavoro: su 'brief', su 'split' e sulle parti che ne nascono. */
  split?: Split;
  /** Solo per 'answer': è fatta delle due parti, una dopo l'altra. */
  joined?: true;
  /** Solo per 'agree' e 'review': va bene così. */
  agrees?: boolean;
  /** Cresce mentre lavora. Nel cloud non si conosce. */
  usage?: Usage;
  /** Token, circa, di ciò che l'altro ha scritto e delle frasi che lo accompagnano: fanno parte dell'ingresso. */
  talk?: number;
  startedAt: number;
  ms?: number;
}

/** Permesso richiesto dall'agente. */
export interface Ask {
  id: string;
  /** Chi lo chiede, se sono in due. */
  by?: Provider;
  title: string;
  /** Il comando, l'indirizzo o il file. */
  detail: string;
  diff?: string;
  /** Si può concedere una volta per tutto il lavoro. */
  always?: boolean;
  /** Modifica un file che non è nella cartella. */
  outside?: boolean;
}

export interface CodeResult {
  branch: string;
  /** Pagina di GitHub con le modifiche. */
  url: string;
  /** La richiesta di modifica, se è stata aperta. */
  pull?: string;
}

export interface CodeTask {
  id: string;
  sessionId: string;
  /** Vuota se ci sono solo allegati. */
  prompt: string;
  attachments?: Attachment[];
  config: CodeConfig;
  demo: boolean;
  /** Svolto con gli abbonamenti: non ha un costo a consumo. */
  plan?: boolean;
  /** Se Claude prepara prima il piano. Solo se gli agenti sono due. */
  guide?: boolean;
  status: 'running' | 'done' | 'error' | 'stopped';
  items: CodeItem[];
  /** Manca se l'agente è uno solo. */
  steps?: CodeStep[];
  ask?: Ask;
  /** Solo nel cloud: il ramo con il lavoro finito. */
  result?: CodeResult;
  notices: string[];
  error?: AppError;
  usage?: Usage;
  cost?: number;
  createdAt: number;
  ms?: number;
}

export type CodeEvent =
  /** Comincia o finisce un intervento. */
  | { type: 'step'; step: CodeStep }
  /** Aggiunge un passaggio o ne sostituisce uno con lo stesso id. */
  | { type: 'item'; item: CodeItem }
  | { type: 'delta'; id: string; text: string }
  | { type: 'ask'; ask: Ask | null }
  | { type: 'result'; result: CodeResult }
  | { type: 'notice'; text: string }
  | { type: 'usage'; usage: Usage; cost: number }
  | { type: 'end'; status: Exclude<CodeTask['status'], 'running'>; error?: AppError; ms: number };

/** Come `applyEvent` per le discussioni: gira uguale sul server e nel browser. */
export function applyCodeEvent(task: CodeTask, ev: CodeEvent): CodeTask {
  switch (ev.type) {
    case 'step': {
      const steps = task.steps ?? [];
      const known = steps.some((s) => s.id === ev.step.id);
      return {
        ...task,
        steps: known ? steps.map((s) => (s.id === ev.step.id ? ev.step : s)) : [...steps, ev.step],
        items: ev.step.status === 'running' ? task.items : task.items.map((i) => (i.step === ev.step.id ? closeItem(i) : i)),
      };
    }
    case 'item': {
      const known = task.items.some((i) => i.id === ev.item.id);
      return {
        ...task,
        items: known ? task.items.map((i) => (i.id === ev.item.id ? ev.item : i)) : [...task.items, ev.item],
      };
    }
    case 'delta':
      return {
        ...task,
        items: task.items.map((i) => (i.id === ev.id && 'text' in i ? { ...i, text: i.text + ev.text } : i)),
      };
    case 'ask':
      return { ...task, ask: ev.ask ?? undefined };
    case 'result':
      return { ...task, result: ev.result };
    case 'notice':
      return task.notices.includes(ev.text) ? task : { ...task, notices: [...task.notices, ev.text] };
    case 'usage':
      return { ...task, usage: ev.usage, cost: ev.cost };
    case 'end':
      return { ...closeTask(task), status: ev.status, error: ev.error, ms: ev.ms };
  }
}

/** Nessun passaggio e nessuna richiesta restano aperti quando il lavoro è finito. */
export function closeTask(task: CodeTask): CodeTask {
  return {
    ...task,
    ask: undefined,
    items: task.items.map(closeItem),
    ...(task.steps && { steps: task.steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' as const } : s)) }),
  };
}

function closeItem(i: CodeItem): CodeItem {
  return i.status === 'running' ? { ...i, status: i.kind === 'text' || i.kind === 'note' ? 'done' : 'error' } : i;
}

/** Testo tagliato al centro: di un output lungo servono l'inizio e la fine. */
export function clip(text: string, max = 12_000): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n… (${(text.length - max).toLocaleString('it-IT')} caratteri nascosti) …\n${text.slice(-half)}`;
}

export function countLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}

export const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

/** Controlla la configurazione arrivata dal browser. Restituisce un messaggio se non va bene. La cartella si verifica a parte. */
export function parseCodeConfig(raw: unknown): CodeConfig | string {
  if (!raw || typeof raw !== 'object') return 'Configurazione non valida.';
  const c = raw as Record<string, unknown>;
  if (c.provider !== 'openai' && c.provider !== 'anthropic') return 'Scegli Claude Agent o Codex.';
  const provider = c.provider;
  if (typeof c.folder !== 'string' || !c.folder.trim()) return c.cloud ? 'Scegli il repository su cui lavorare.' : 'Scegli la cartella su cui lavorare.';
  if (typeof c.model !== 'string' || !modelInfo(provider, c.model)) return 'Il modello scelto non è disponibile.';
  const effort = codeEfforts(provider, c.model).find((e) => e === c.effort);
  if (!effort) return 'Il livello di sforzo non è disponibile per questo modello.';
  const access = accessFor(provider).find((a) => a.id === c.access)?.id;
  if (!access) return 'Il permesso scelto non è disponibile per questo agente.';
  const config: CodeConfig = { provider, folder: c.folder.trim(), model: c.model, effort, access };
  if (c.cloud !== undefined) {
    const { base, env } = (c.cloud ?? {}) as Record<string, unknown>;
    if (typeof base !== 'string' || !base) return 'Scegli il ramo da cui partire.';
    if (access !== 'read' && access !== 'edit') return 'Questo permesso non esiste nel cloud: scegli “Modifica” o “Solo risposta”.';
    const id = typeof env === 'string' ? env.trim() : '';
    if (id && !/^[\w-]{1,100}$/.test(id)) return 'Il codice dell’ambiente di Codex contiene solo lettere, numeri e trattini.';
    config.cloud = { base, ...(id && { env: id }) };
  }
  if (c.partner === undefined) return config;
  const other = otherProvider(provider);
  const { model, effort: level } = (c.partner ?? {}) as Record<string, unknown>;
  const partnerEffort = typeof model === 'string' && codeEfforts(other, model).find((e) => e === level);
  if (typeof model !== 'string' || !partnerEffort) return `Controlla modello e sforzo di ${AGENT_NAME[other]}.`;
  return { ...config, partner: { model, effort: partnerEffort } };
}
