import { randomUUID } from 'node:crypto';
import { ONLY_FILES, type Attachment } from '@/lib/attachments';
import {
  botCost,
  botTeam,
  limitReached,
  MAX_BOTS,
  MAX_MEMORY,
  MAX_REMINDERS,
  monthOf,
  nextCheck,
  parseReply,
  reminderTime,
  soloBot,
  spentNow,
  type Bot,
  type BotConfig,
  type BotEntry,
  type BotStep,
  type BotSummary,
  type EntryKind,
  type Reminder,
} from '@/lib/bots';
import { COMPANY_NAME, quickModel } from '@/lib/catalog';
import type { ErrorCode, Provider, Usage } from '@/lib/types';
import { botSystem, checkTask, introTask, PASS, reminderTask, replyTask, scoutTask, withFindings, wokeUp } from './bot-prompts';
import { liveBotCaller, type BotCall, type BotCaller } from './bot-providers';
import { behindToday } from './balance';
import { answerTogether, type Voice } from './bot-together';
import {
  countUnread,
  deleteBot,
  deleteEntry,
  dueBots,
  findBot,
  getUser,
  insertBot,
  listBots,
  listEntries,
  patchBot,
  saveEntry,
} from './db';
import { demoBotCaller } from './bot-demo';
import { NEEDS_USER, toAppError } from './errors';
import { materials, removeFilesOf } from './files';
import { HttpError } from './http';
import { loadKey } from './keys';
import { metered } from './meter';
import { planBotCaller } from './plan-callers';
import { assertPlan } from './plan-programs';

// Il lavoro dei bot. Come le discussioni, gira sul server slegato dal browser:
// a svegliarlo è un messaggio dell'utente, un controllo programmato o un promemoria.

interface Live {
  entry: BotEntry;
  abort: AbortController;
  doing: string;
}

// Lo scheduler e le API sono caricati da Next come moduli separati: lo stato in comune sta su globalThis.
const g = globalThis as unknown as { __councilBots?: Map<string, Live>; __councilBotTimer?: NodeJS.Timeout };
const live = (g.__councilBots ??= new Map());

const TICK_MS = 15_000;
/** Lavori automatici in contemporanea: dopo una pausa del server non devono partire tutti insieme. */
const MAX_PARALLEL = 3;
const RETRY_MS = 10 * 60_000;
const MAX_RETRIES = 2;
/** Problemi passeggeri: un controllo programmato vale la pena di ripeterlo poco dopo. */
const TRANSIENT: ReadonlySet<ErrorCode> = new Set(['network', 'timeout', 'overloaded', 'rate_limit']);

const HISTORY_MESSAGES = 10;
const HISTORY_CHARS = 12_000;
/** Gli allegati si rimandano ai modelli solo mentre se ne parla: a ogni controllo sarebbe una spesa inutile. */
const FILE_MESSAGES = 4;

// ---------- Lettura ----------

/** Le righe della chat; un lavoro rimasto a metà per un riavvio risulta interrotto. */
export function entriesOf(botId: string): BotEntry[] {
  return listEntries(botId).map((e) => {
    if (e.status !== 'running') return e;
    const now = live.get(botId)?.entry;
    if (now?.id === e.id) return now;
    return {
      ...e,
      status: 'stopped',
      error: { code: 'stopped', message: 'Il server è stato riavviato prima della fine del lavoro.' },
    };
  });
}

export function summaryOf(bot: Bot): BotSummary {
  // Un errore compare in anteprima solo se il bot è fermo e aspetta l'utente.
  const textOf = (e: BotEntry) => (e.quiet ? '' : e.text || (bot.problem && e.error?.message) || '');
  const shown = entriesOf(bot.id).findLast((e) => e.status !== 'running' && textOf(e));
  return {
    ...bot,
    unread: countUnread(bot.id),
    doing: live.get(bot.id)?.doing ?? null,
    last: shown ? { id: shown.id, text: textOf(shown).slice(0, 200), at: shown.createdAt + (shown.ms ?? 0) } : null,
  };
}

export const summaries = (userId: string) => listBots(userId).map(summaryOf);

// ---------- Azioni dell'utente ----------

export async function createBot(userId: string, config: BotConfig, timezone: string): Promise<Bot> {
  await assertReady(userId, config);
  if (listBots(userId).length >= MAX_BOTS) throw new HttpError(409, `Puoi avere al massimo ${MAX_BOTS} bot.`);
  const now = Date.now();
  const bot: Bot = {
    ...config,
    id: randomUUID(),
    timezone,
    active: true,
    memory: '',
    reminders: [],
    nextCheckAt: nextCheck(config.schedule, timezone, now),
    spent: 0,
    spentMonth: monthOf(now, timezone),
    createdAt: now,
  };
  insertBot(userId, bot);
  void work(bot.id, 'intro');
  return bot;
}

export function removeBot(id: string) {
  live.get(id)?.abort.abort();
  deleteBot(id);
  removeFilesOf(id);
}

/** Mette in pausa o riattiva. Alla ripresa l'orario si ricalcola da adesso. */
export function setActive(id: string, active: boolean) {
  patchBot(id, (b) => ({
    active,
    problem: undefined,
    retries: 0,
    nextCheckAt: active ? nextCheck(b.schedule, b.timezone, Date.now()) : null,
  }));
}

export function configure(id: string, config: BotConfig, timezone: string) {
  patchBot(id, (b) => {
    const same = JSON.stringify(b.schedule) === JSON.stringify(config.schedule) && b.timezone === timezone;
    return {
      ...config,
      timezone,
      nextCheckAt: same || !b.active ? b.nextCheckAt : nextCheck(config.schedule, timezone, Date.now()),
    };
  });
}

/** Va chiamata dopo `assertReady`: gli allegati si assegnano al bot solo se può leggerli. */
export function say(userId: string, bot: Bot, text: string, attachments: Attachment[] = []) {
  // Le trascrizioni sono già state pagate: contano nel limite di spesa del bot.
  const paid = attachments.reduce((sum, a) => sum + (a.cost ?? 0), 0);
  if (paid) patchBot(bot.id, (b) => ({ spent: spentNow(b, Date.now()) + paid, spentMonth: monthOf(Date.now(), b.timezone) }));
  saveEntry(bot.id, {
    id: randomUUID(),
    kind: 'user',
    status: 'done',
    text,
    ...(attachments.length && { attachments }),
    sources: [],
    searches: [],
    demo: getUser(userId)?.demo,
    createdAt: Date.now(),
  });
  answerPending(bot.id); // se sta già lavorando, risponderà appena finisce
}

export async function checkNow(userId: string, bot: Bot) {
  await assertReady(userId, bot);
  if (live.has(bot.id)) throw new HttpError(409, `${bot.name} sta già lavorando.`);
  void work(bot.id, 'check', { asked: true });
}

export function stopWork(id: string) {
  live.get(id)?.abort.abort();
}

export async function retryLast(userId: string, bot: Bot) {
  await assertReady(userId, bot);
  const last = entriesOf(bot.id).at(-1);
  const failed = last?.status === 'error' || last?.status === 'stopped';
  if (live.has(bot.id) || !failed || last.kind === 'reminder' || last.kind === 'user') {
    throw new HttpError(409, 'Non c’è nulla da riprovare.');
  }
  deleteEntry(last.id);
  if (last.kind === 'reply') answerPending(bot.id);
  else void work(bot.id, last.kind, { asked: true });
}

/** Avvisa subito se il bot non può lavorare, invece di farglielo scoprire a metà. */
export async function assertReady(userId: string, bot: BotConfig | Bot): Promise<void> {
  const user = getUser(userId);
  if (user?.demo) return;
  if (user?.source === 'plan') return assertPlan(botTeam(bot));
  const missing = botTeam(bot).find((p) => !loadKey(userId, p));
  if (missing) {
    throw new HttpError(409, `${missingKey(missing)} In alternativa attiva la modalità demo.`);
  }
  if ('spent' in bot && limitReached(bot)) throw new HttpError(409, LIMIT_TEXT);
}

const LIMIT_TEXT = 'Il bot ha raggiunto il limite di spesa di questo mese. Alzalo con “Modifica bot” per continuare.';
const missingKey = (p: Provider) => `Manca la chiave API di ${COMPANY_NAME[p]}. Aggiungila dalle impostazioni.`;

// ---------- Lavoro ----------

function answerPending(id: string) {
  if (!live.has(id) && listEntries(id, 1)[0]?.kind === 'user') void work(id, 'reply');
}

/** La chat così come la vede il modello. Gli esempi della demo non finiscono nel contesto di quelli veri. */
function historyFor(entries: BotEntry[], demo: boolean, timezone: string) {
  const messages: { role: 'user' | 'assistant'; content: string; files?: Attachment[] }[] = [];
  let size = 0;
  for (const e of entries.toReversed()) {
    if (e.status !== 'done' || e.quiet || !(e.text || e.attachments) || !!e.demo !== demo) continue;
    size += e.text.length;
    if (messages.length >= HISTORY_MESSAGES || size > HISTORY_CHARS) break;
    if (e.kind === 'user') messages.unshift({ role: 'user', content: e.text || ONLY_FILES, files: e.attachments });
    else {
      messages.unshift({ role: 'assistant', content: `<messaggio>\n${e.text}\n</messaggio>` });
      if (e.kind !== 'reply') messages.unshift({ role: 'user', content: wokeUp(e.createdAt, timezone) });
    }
  }
  while (messages[0]?.role === 'assistant') messages.shift();
  return messages;
}

const FIRST_STEP: Record<Exclude<EntryKind, 'user'>, string> = {
  intro: 'Si prepara',
  reply: 'Ci pensa',
  check: 'Controlla',
  reminder: 'Prepara un promemoria',
};

async function work(
  id: string,
  kind: Exclude<EntryKind, 'user'>,
  opts: { asked?: boolean; due?: Reminder[] } = {},
): Promise<void> {
  const found = findBot(id);
  if (!found || live.has(id)) return;
  const { bot, userId } = found;
  const user = getUser(userId);
  const demo = !!user?.demo;
  /** Con gli abbonamenti non c'è un costo a consumo: il limite di spesa non serve. */
  const plan = !demo && user?.source === 'plan';
  const paid = !demo && !plan;
  const before = entriesOf(id);
  const startedAt = Date.now();
  const job: Live = {
    entry: {
      id: randomUUID(),
      kind,
      status: 'running',
      text: '',
      sources: [],
      searches: [],
      demo,
      ...(plan && { plan }),
      model: bot.model,
      createdAt: startedAt,
    },
    abort: new AbortController(),
    doing: FIRST_STEP[kind],
  };
  live.set(id, job);
  saveEntry(id, job.entry);

  /** Chiude il lavoro. `unread` fa comparire il pallino accanto al bot. */
  const close = (patch: Partial<BotEntry>, unread: boolean) => {
    live.delete(id);
    saveEntry(id, { ...job.entry, ...patch, ms: Date.now() - startedAt }, unread);
  };

  // Si aggiorna a ogni intervento concluso: se il lavoro si ferma a metà, quelli già fatti sono stati pagati.
  const usage: Usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let cost = 0;
  const pay = (b: Bot, now: number) => ({ spent: spentNow(b, now) + cost, spentMonth: monthOf(now, b.timezone) });

  try {
    const pending = before.slice(before.findLastIndex((e) => e.kind !== 'user') + 1);
    const message = pending.map((e) => e.text).filter(Boolean).join('\n\n') || ONLY_FILES;
    const sent = kind === 'reply' ? pending.flatMap((e) => e.attachments ?? []) : [];
    const task =
      kind === 'intro'
        ? introTask(bot, startedAt)
        : kind === 'reply'
          ? replyTask(bot, startedAt, message)
          : kind === 'check'
            ? checkTask(bot, startedAt, !!opts.asked)
            : reminderTask(bot, startedAt, opts.due ?? []);

    const callers: Partial<Record<Provider, BotCaller>> = {};
    const example = demo && demoBotCaller(bot, kind, message, opts.due ?? []);
    for (const p of botTeam(bot)) {
      const key = paid && loadKey(userId, p);
      if (paid && !key) throw new NotReady('missing_key', missingKey(p));
      callers[p] = example || metered({ userId, area: 'bot', ref: id, plan }, plan ? planBotCaller : liveBotCaller(key as string));
    }
    if (paid && limitReached(bot, startedAt)) throw new NotReady('stopped', LIMIT_TEXT);

    /** Con un modello solo prova prima quello più leggero, tranne se l'utente ha chiesto lui il controllo o vuole uno sforzo alto. In due si dividono il lavoro. */
    const light = demo || (bot.partner && kind !== 'intro') || kind === 'reminder' || opts.asked ? null : quickModel(bot.provider, bot.model, bot.effort);

    const speak = async (
      stage: BotStep['kind'] | undefined,
      provider: Provider,
      messages: BotCall['messages'],
      signal: AbortSignal,
      { web, ...solo }: Voice = soloBot(bot, provider),
    ) => {
      const r = await callers[provider]!({
        stage,
        provider,
        ...solo,
        system: botSystem(bot),
        messages,
        web: bot.web && kind !== 'intro' && web !== false,
        timezone: bot.timezone,
        signal,
        onSearch: (query) => {
          job.doing = `Cerca “${query}”`;
          if (job.entry.searches.length < 20 && !job.entry.searches.includes(query)) job.entry.searches.push(query);
        },
      });
      for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += r.usage[k];
      if (paid) cost += botCost(provider, solo.model, r.usage, r.paidSearches);
      return r;
    };

    const past = historyFor(
      kind === 'reply' ? before.slice(0, before.length - pending.length) : before,
      demo,
      bot.timezone,
    );
    const ready = materials([...past.map((m) => m.files), sent], kind === 'reply' ? FILE_MESSAGES : 0);
    const history = past.map(({ role, content }, i) => ({ role, content, parts: ready[i] }));
    const parts = ready.at(-1);
    const { signal } = job.abort;
    const full = async (task: string) =>
      bot.partner && kind !== 'intro'
        ? await answerTogether({ bot, kind, routine: kind === 'check' && !opts.asked, behind: demo ? null : behindToday(userId, plan), history, task, parts, signal, speak, onStage: (doing) => (job.doing = doing) })
        : { ...(await speak(undefined, bot.provider, [...history, { role: 'user', content: task, parts }], signal)), steps: [], notices: [] };

    /** Prima prova il modello più leggero: molti messaggi e quasi tutti i controlli finiscono qui. */
    const tried = light
      ? await speak('scout', bot.provider, [...history, { role: 'user', content: kind === 'intro' ? task : scoutTask(task, kind === 'check'), parts }], signal, { model: light, effort: 'low' }).catch((e) => {
          if (signal.aborted) throw e;
          return null;
        })
      : null;
    const heard = tried && !PASS.test(tried.text) && !tried.truncated ? parseReply(tried.text) : null;
    const enough = !!heard && (kind === 'check' ? !heard.message && !!heard.quiet : !!heard.message);
    const found = kind === 'check' && tried && !enough ? tried.text.replace(PASS, '').trim() : '';
    if (tried && !enough) job.doing = FIRST_STEP[kind];
    const result: Awaited<ReturnType<typeof answerTogether>> = enough ? { ...tried!, steps: [], notices: [], model: light! } : await full(found ? withFindings(task, found) : task);
    // Le pagine trovate al primo giro contano se la risposta le cita.
    const sources = [...result.sources, ...(enough ? [] : (tried?.sources ?? [])).filter((s) => result.text.includes(s.url) && !result.sources.some((r) => r.url === s.url))];

    const now = Date.now();
    const reply = parseReply(result.text);

    const set: Reminder[] = [];
    let missed = 0;
    for (const r of reply.reminders) {
      const at = reminderTime(r.when, bot.timezone, now);
      if (at === null || !r.text || bot.reminders.length + set.length >= MAX_REMINDERS) missed++;
      else set.push({ id: randomUUID(), at, text: r.text.slice(0, 500) });
    }

    const after = patchBot(id, (b) => ({
      ...pay(b, now),
      reminders: [...b.reminders, ...set].sort((x, y) => x.at - y.at),
      // Se nel frattempo l'utente ha corretto gli appunti, vince la sua versione.
      ...(reply.memory !== null && b.memory === bot.memory && { memory: reply.memory.slice(0, MAX_MEMORY) }),
      retries: 0,
      // Il problema che lo aveva fermato è risolto: riprende da solo.
      ...(b.problem && { problem: undefined, active: true, nextCheckAt: nextCheck(b.schedule, b.timezone, now) }),
    }));
    if (!after) return void live.delete(id); // eliminato mentre lavorava

    const quiet = kind === 'check' && !reply.message;
    const notices = [
      ...result.notices,
      missed > 0 && 'Un promemoria non è stato impostato: la data non era valida. Chiediglielo di nuovo.',
      result.truncated && 'Il messaggio ha raggiunto la lunghezza massima ed è incompleto.',
      paid && !limitReached(bot, now) && limitReached(after, now) && LIMIT_TEXT,
    ].filter(Boolean);
    close(
      {
        status: 'done',
        text: reply.message || reply.quiet || (quiet ? 'Nessuna novità.' : 'Fatto.'),
        ...(quiet && { quiet }),
        sources,
        ...(result.model && { model: result.model }),
        ...(set.length && { reminders: set }),
        ...(notices.length && { notice: notices.join(' ') }),
        ...(result.steps.length && { steps: result.steps }),
        usage,
        cost,
      },
      !quiet,
    );
  } catch (e) {
    if (!findBot(id)) return void live.delete(id);
    if (cost) patchBot(id, (b) => pay(b, Date.now()));
    const error =
      e instanceof NotReady ? { code: e.code, message: e.message, provider: bot.provider } : toAppError(e, bot.provider);

    if (kind === 'reminder') {
      // Un promemoria arriva comunque, anche se il modello non risponde.
      close({ status: 'done', text: (opts.due ?? []).map((r) => `**Promemoria:** ${r.text}`).join('\n\n') }, true);
    } else if (job.abort.signal.aborted) {
      close({ status: 'stopped', error: { code: 'stopped', message: 'Interrotto.' } }, false);
    } else if (NEEDS_USER.has(error.code) && error.code !== 'stopped' && error.code !== 'too_long') {
      // Chiave, credito o modello: riprovare a ogni controllo sarebbe inutile, il bot si ferma e lo dice.
      patchBot(id, { active: false, problem: error.message, nextCheckAt: null });
      close({ status: 'error', error }, true);
    } else {
      let again = false;
      if (kind === 'check' && !opts.asked && TRANSIENT.has(error.code)) {
        patchBot(id, (b) => {
          const tries = b.retries ?? 0;
          if (!b.active || tries >= MAX_RETRIES) return { retries: 0 };
          again = true;
          return { retries: tries + 1, nextCheckAt: Math.min(Date.now() + RETRY_MS, b.nextCheckAt ?? Infinity) };
        });
      }
      close({ status: 'error', error, notice: again ? 'Riproverà da solo tra poco.' : undefined }, false);
    }
  }
  answerPending(id);
}

class NotReady extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// ---------- Sveglia ----------

/** Fa partire ciò che è in scadenza. I lavori saltati a server spento si recuperano una volta sola. */
export function tick(now = Date.now()) {
  for (const id of dueBots(now)) {
    if (live.size >= MAX_PARALLEL) return;
    const found = findBot(id);
    if (!found || live.has(id)) continue;
    const { bot, userId } = found;

    const due = bot.reminders.filter((r) => r.at <= now);
    if (due.length) {
      patchBot(id, { reminders: bot.reminders.filter((r) => r.at > now) });
      void work(id, 'reminder', { due });
      continue; // un eventuale controllo parte al giro successivo
    }

    // Si conta dall'orario previsto, così "ogni ora" non slitta un po' a ogni giro.
    const planned = nextCheck(bot.schedule, bot.timezone, bot.nextCheckAt ?? now);
    patchBot(id, {
      nextCheckAt: planned && planned > now ? planned : nextCheck(bot.schedule, bot.timezone, now),
    });
    const user = getUser(userId);
    if (!limitReached(bot, now) || user?.demo || user?.source === 'plan') void work(id, 'check');
  }
}

export function startScheduler() {
  clearInterval(g.__councilBotTimer);
  const safeTick = () => {
    try {
      tick();
    } catch (e) {
      console.error(e);
    }
  };
  g.__councilBotTimer = setInterval(safeTick, TICK_MS);
  g.__councilBotTimer.unref();
  setTimeout(safeTick, 2_000).unref();
}
