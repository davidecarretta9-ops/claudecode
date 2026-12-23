import type { Attachment } from './attachments';
import { effortsFor, estimateCost, modelInfo, otherProvider, PROVIDER_NAME } from './catalog';
import { EYES, isColor, isScene, type Eyes } from './look';
import type { AppError, Effort, Provider, Usage } from './types';

// Bot: assistenti che lavorano in background e scrivono per primi.
// Qui ci sono i dati e le regole condivise tra browser e server.

export const SHAPES = ['disco', 'fiore', 'quadro', 'goccia', 'sasso', 'arco'] as const;
export type Shape = (typeof SHAPES)[number];

/** Ogni quanto il bot controlla da solo. Gli orari sono nel fuso di chi lo ha creato. */
export type Schedule =
  | { kind: 'manual' }
  | { kind: 'hours'; every: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; time: string }
  | { kind: 'weekly'; day: number; time: string };

export interface BotConfig {
  name: string;
  shape: Shape;
  eyes?: Eyes;
  /** "#rrggbb". Assente: il colore di chi lo guida. */
  color?: string;
  /** Ambiente della sua chat. Assente: quello dell'app. */
  scene?: string;
  /** Incarico, scritto dall'utente. */
  instructions: string;
  /** Chi lo guida. Se lavorano insieme, chi scrive la risposta. */
  provider: Provider;
  model: string;
  effort: Effort;
  /** Presente se ChatGPT e Claude lavorano insieme: modello e sforzo dell'altro. */
  partner?: { model: string; effort: Effort };
  web: boolean;
  schedule: Schedule;
  /** Dollari al mese: raggiunto il limite il bot si ferma. */
  monthlyLimit: number;
}

/** Modello e sforzo di uno solo dei due. */
export const soloBot = (b: BotConfig, provider: Provider): { model: string; effort: Effort } =>
  provider === b.provider || !b.partner ? { model: b.model, effort: b.effort } : b.partner;

/** Chi ci lavora, a partire da chi scrive. */
export const botTeam = (b: BotConfig): Provider[] => (b.partner ? [b.provider, otherProvider(b.provider)] : [b.provider]);

export interface Reminder {
  id: string;
  at: number;
  text: string;
}

export interface Bot extends BotConfig {
  id: string;
  timezone: string;
  active: boolean;
  /** Appunti del bot, visibili e modificabili dall'utente. */
  memory: string;
  reminders: Reminder[];
  /** Prossimo controllo automatico. Null se è in pausa o lavora solo su richiesta. */
  nextCheckAt: number | null;
  /** Problema che deve risolvere l'utente: finché c'è, il bot resta in pausa. */
  problem?: string;
  /** Tentativi ravvicinati dopo un errore passeggero. */
  retries?: number;
  spent: number;
  /** Mese a cui si riferisce `spent`, ad esempio "2026-12". */
  spentMonth: string;
  createdAt: number;
}

/** Un bot come lo vede la barra laterale. */
export interface BotSummary extends Bot {
  unread: number;
  /** Cosa sta facendo in questo momento, se sta lavorando. */
  doing: string | null;
  last: { id: string; text: string; at: number } | null;
}

export interface Source {
  title: string;
  url: string;
}

/** Un intervento, quando ChatGPT e Claude lavorano insieme. */
export interface BotStep {
  /** `scout`: il modello più leggero, che prova per primo in un bot con un modello solo. Non si mostra.
   * `draft`, `review` e `fix` restano per i messaggi salvati. */
  kind: 'scout' | 'split' | 'agree' | 'part' | 'draft' | 'final' | 'review' | 'fix';
  provider: Provider;
  model: string;
  /** Proposta o osservazioni. */
  text?: string;
  /** Il piano va bene, o la risposta nei messaggi salvati. */
  agrees?: boolean;
  usage?: Usage;
  /** Token, circa, di ciò che l'altro ha scritto e delle istruzioni per lavorare in due: fanno parte dell'ingresso. */
  talk?: number;
  failed?: boolean;
}

export type EntryKind = 'user' | 'intro' | 'reply' | 'check' | 'reminder';

/** Una riga della chat: un messaggio dell'utente oppure un lavoro del bot. */
export interface BotEntry {
  id: string;
  kind: EntryKind;
  status: 'running' | 'done' | 'error' | 'stopped';
  text: string;
  /** Solo per i messaggi dell'utente. */
  attachments?: Attachment[];
  /** Controllo concluso senza nulla da segnalare: `text` contiene il motivo. */
  quiet?: boolean;
  sources: Source[];
  /** Ricerche fatte sul web. */
  searches: string[];
  /** Come ci sono arrivati, se hanno lavorato insieme. */
  steps?: BotStep[];
  /** Promemoria impostati con questo messaggio. */
  reminders?: Reminder[];
  notice?: string;
  demo?: boolean;
  /** Svolto con gli abbonamenti: non ha un costo a consumo. */
  plan?: boolean;
  model?: string;
  usage?: Usage;
  cost?: number;
  ms?: number;
  error?: AppError;
  createdAt: number;
}

export const MAX_BOTS = 20;
export const MAX_INSTRUCTIONS = 8_000;
export const MAX_MEMORY = 6_000;
export const MAX_MESSAGE = 20_000;
export const MAX_REMINDERS = 30;

export const HOURS = [1, 2, 3, 6, 12];
export const DAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];

/** Prezzo di una ricerca, uguale per OpenAI e Anthropic: 10 $ ogni 1.000. I token letti si pagano a parte. */
export const SEARCH_PRICE = 0.01;

export const botCost = (provider: Provider, model: string, usage: Usage, searches: number) =>
  estimateCost(provider, model, usage) + searches * SEARCH_PRICE;

// ---------- Orari ----------

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** Data e ora lette sull'orologio di un certo fuso. */
export function wallTime(t: number, timezone: string): Wall {
  let f = formats.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    formats.set(timezone, f);
  }
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)]));
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute };
}

/** Istante in cui l'orologio di quel fuso segna quell'ora, anche a cavallo dell'ora legale. */
export function fromWall(w: Wall, timezone: string): number {
  const target = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  let t = target;
  for (let i = 0; i < 3; i++) {
    const seen = wallTime(t, timezone);
    const diff = target - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    if (!diff) break;
    t += diff;
  }
  return t;
}

export function isTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const parseTime = (time: string) => time.split(':').map(Number) as [number, number];

/** Primo controllo dopo `after`. Null se il bot lavora solo su richiesta. */
export function nextCheck(schedule: Schedule, timezone: string, after: number): number | null {
  if (schedule.kind === 'manual') return null;
  if (schedule.kind === 'hours') return after + schedule.every * 3_600_000;
  const [hour, minute] = parseTime(schedule.time);
  const today = wallTime(after, timezone);
  for (let i = 0; i <= 8; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const weekday = date.getUTCDay();
    if (schedule.kind === 'weekly' && weekday !== schedule.day) continue;
    if (schedule.kind === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
    const t = fromWall(
      { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour, minute },
      timezone,
    );
    if (t > after) return t;
  }
  return null;
}

export const monthOf = (t: number, timezone: string) => {
  const w = wallTime(t, timezone);
  return `${w.year}-${String(w.month).padStart(2, '0')}`;
};

/** Spesa del mese in corso: il conteggio riparte da zero ogni mese. */
export const spentNow = (bot: Pick<Bot, 'spent' | 'spentMonth' | 'timezone'>, now = Date.now()) =>
  bot.spentMonth === monthOf(now, bot.timezone) ? bot.spent : 0;

export const limitReached = (bot: Bot, now = Date.now()) => spentNow(bot, now) >= bot.monthlyLimit;

export function describeSchedule(s: Schedule): string {
  switch (s.kind) {
    case 'manual':
      return 'Solo quando glielo chiedi';
    case 'hours':
      return s.every === 1 ? 'Ogni ora' : `Ogni ${s.every} ore`;
    case 'daily':
      return `Ogni giorno alle ${s.time}`;
    case 'weekdays':
      return `Dal lunedì al venerdì alle ${s.time}`;
    case 'weekly':
      return `Ogni ${DAYS[s.day]} alle ${s.time}`;
  }
}

/** Ad esempio "oggi alle 14:00" oppure "mar 23 dic alle 09:00". */
export function whenLabel(t: number, now = Date.now()): string {
  const day = (x: number) => new Date(x).setHours(0, 0, 0, 0);
  const time = new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((day(t) - day(now)) / 86_400_000);
  const label =
    days === 0
      ? 'oggi'
      : days === 1
        ? 'domani'
        : days === -1
          ? 'ieri'
          : new Date(t).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${label} alle ${time}`;
}

// ---------- Controllo dei dati in arrivo dal browser ----------

function parseSchedule(raw: unknown): Schedule | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (s.kind === 'manual') return { kind: 'manual' };
  if (s.kind === 'hours') return HOURS.includes(s.every as number) ? { kind: 'hours', every: s.every as number } : null;
  if (typeof s.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) return null;
  if (s.kind === 'daily' || s.kind === 'weekdays') return { kind: s.kind, time: s.time };
  if (s.kind === 'weekly' && Number.isInteger(s.day) && DAYS[s.day as number]) {
    return { kind: 'weekly', day: s.day as number, time: s.time };
  }
  return null;
}

/** Restituisce la configurazione pulita oppure un messaggio che dice cosa correggere. */
export function parseBotConfig(raw: unknown): BotConfig | string {
  if (!raw || typeof raw !== 'object') return 'Richiesta non valida.';
  const c = raw as Record<string, unknown>;
  const name = typeof c.name === 'string' ? c.name.replace(/\s+/g, ' ').trim() : '';
  if (!name) return 'Dai un nome al bot.';
  if (name.length > 40) return 'Il nome può avere al massimo 40 caratteri.';
  const instructions = typeof c.instructions === 'string' ? c.instructions.trim() : '';
  if (!instructions) return 'Scrivi cosa deve fare il bot.';
  if (instructions.length > MAX_INSTRUCTIONS) return 'La descrizione dell’incarico è troppo lunga.';
  const provider = c.provider;
  if (provider !== 'openai' && provider !== 'anthropic') return 'Scegli chi guida il bot.';
  if (typeof c.model !== 'string' || !modelInfo(provider, c.model)) return 'Scegli un modello dall’elenco.';
  const effort = effortsFor(provider, c.model).find((e) => e === c.effort);
  if (!effort) return 'Il livello di sforzo non è disponibile per questo modello.';
  let partner: BotConfig['partner'];
  if (c.partner !== undefined) {
    const other = otherProvider(provider);
    const p = (c.partner ?? {}) as Record<string, unknown>;
    const level =
      typeof p.model === 'string' && modelInfo(other, p.model) && effortsFor(other, p.model).find((e) => e === p.effort);
    if (typeof p.model !== 'string' || !level) return `Controlla modello e sforzo di ${PROVIDER_NAME[other]}.`;
    partner = { model: p.model, effort: level };
  }
  const schedule = parseSchedule(c.schedule);
  if (!schedule) return 'Controlla giorno e orario.';
  const limit = c.monthlyLimit;
  if (typeof limit !== 'number' || !(limit >= 0.1 && limit <= 1000)) {
    return 'Il limite di spesa deve essere tra 0,10 e 1.000 dollari.';
  }
  return {
    name,
    shape: SHAPES.find((s) => s === c.shape) ?? 'disco',
    // Questi tre e `partner` sono sempre presenti, anche vuoti: togliendoli si deve cancellare la scelta di prima.
    eyes: EYES.find((e) => e === c.eyes),
    color: isColor(c.color) ? c.color : undefined,
    scene: isScene(c.scene) ? c.scene : undefined,
    instructions,
    provider,
    model: c.model,
    effort,
    partner,
    web: c.web === true,
    schedule,
    monthlyLimit: Math.round(limit * 100) / 100,
  };
}

// ---------- Lettura delle risposte ----------

export interface BotReply {
  /** Messaggio da mostrare. Vuoto se non c'è nulla da segnalare. */
  message: string;
  quiet: string | null;
  /** Nuovi appunti completi, oppure null se non cambiano. */
  memory: string | null;
  reminders: { when: string; text: string }[];
}

const TAGS = 'messaggio|nessuna_novita|memoria|promemoria|semplice';

/**
 * Il bot risponde con sezioni marcate (vedi `bot-prompts.ts`).
 * Ciò che scrive fuori, ad esempio tra una ricerca e l'altra, non è per l'utente.
 * Se dimentica le marcature si mostra comunque il testo: meglio un messaggio in più che uno perso.
 */
export function parseReply(raw: string): BotReply {
  const section = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)(?:</${tag}>|$)`, 'i').exec(raw)?.[1].trim();
  const reminders = [...raw.matchAll(/<promemoria\s+quando=["“”']([^"“”']+)["“”']\s*>([\s\S]*?)<\/promemoria>/gi)].map(
    (m) => ({ when: m[1].trim(), text: m[2].trim() }),
  );
  // Gli appunti contano solo se la sezione è chiusa: un testo troncato non deve cancellare quelli vecchi.
  const memory = /<memoria>([\s\S]*?)<\/memoria>/i.exec(raw)?.[1].trim() ?? null;
  let message = section('messaggio') ?? '';
  const quiet = message ? null : (section('nessuna_novita') ?? null);
  if (!message && quiet === null) {
    message = raw
      .replace(/<(memoria|promemoria)\b[^>]*>[\s\S]*?(<\/\1>|$)/gi, '')
      .replace(new RegExp(`</?(${TAGS})\\b[^>]*>`, 'gi'), '')
      .trim();
  }
  return { message, quiet, memory, reminders };
}

/** "2026-12-23T09:00" nel fuso del bot. Null se non è una data vera o se è già passata. */
export function reminderTime(when: string, timezone: string, now = Date.now()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(when);
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59) return null;
  const t = fromWall({ year, month, day, hour, minute }, timezone);
  return t > now - 60_000 && t < now + 5 * 366 * 86_400_000 ? t : null;
}
