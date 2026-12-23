import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Attachment } from '@/lib/attachments';
import { closeOpenSteps } from '@/lib/turn';
import type { Bot, BotEntry } from '@/lib/bots';
import type { CloudKey } from '@/lib/cloud';
import { closeTask, type CodeSession, type CodeTask } from '@/lib/code';
import { DEFAULT_LOOK, parseLook } from '@/lib/look';
import type { Social } from '@/lib/social';
import type { ChatSummary, KeyInfo, Provider, SessionConfig, Source, Turn, Usage, User } from '@/lib/types';
import type { PlanLimit } from '@/lib/limits';
import type { TokenArea, TokenReport, TokenTable } from '@/lib/tokens';

export const dataDir = () => path.resolve(/* turbopackIgnore: true */ process.env.COUNCIL_DATA_DIR || 'data');

// In sviluppo Next ricarica i moduli: la connessione resta su globalThis per non riaprirla ogni volta.
const g = globalThis as unknown as { __councilDb?: DatabaseSync };

function db(): DatabaseSync {
  if (g.__councilDb) return g.__councilDb;
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const d = new DatabaseSync(path.join(dataDir(), 'council.db'));
  d.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      demo INTEGER NOT NULL DEFAULT 0,
      onboarded INTEGER NOT NULL DEFAULT 0,
      show_metrics INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logins (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS identities (
      provider TEXT NOT NULL,
      subject TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (provider, subject),
      UNIQUE (user_id, provider)
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      secret TEXT NOT NULL,
      last4 TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, provider)
    );
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      config TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chats_user ON chats(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS turns_chat ON turns(chat_id, created_at);
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      wake_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bots_user ON bots(user_id, created_at);
    CREATE INDEX IF NOT EXISTS bots_wake ON bots(wake_at);
    CREATE TABLE IF NOT EXISTS bot_entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      unread INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS bot_entries_bot ON bot_entries(bot_id, seq);
    CREATE TABLE IF NOT EXISTS code_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      memory TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS code_sessions_user ON code_sessions(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS code_tasks (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS code_tasks_session ON code_tasks(session_id, seq);
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      owner TEXT,
      data TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS files_user ON files(user_id);
    CREATE INDEX IF NOT EXISTS files_owner ON files(owner);
    CREATE TABLE IF NOT EXISTS token_use (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      area TEXT NOT NULL,
      ref TEXT NOT NULL,
      provider TEXT NOT NULL,
      input INTEGER NOT NULL,
      cache_read INTEGER NOT NULL,
      cache_write INTEGER NOT NULL,
      output INTEGER NOT NULL,
      PRIMARY KEY (user_id, ref, day, area, provider)
    );
    CREATE INDEX IF NOT EXISTS token_use_day ON token_use(user_id, day);
    CREATE TABLE IF NOT EXISTS plan_use (
      provider TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
  `);
  // Colonne aggiunte dopo: chi aveva già Council le riceve al primo avvio.
  const columns = d.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  for (const name of ['look', 'source']) if (!columns.includes(name)) d.exec(`ALTER TABLE users ADD COLUMN ${name} TEXT`);
  g.__councilDb = d;
  return d;
}

type Row = Record<string, string | number>;
type Arg = string | number | null;
const one = (sql: string, ...args: Arg[]) => db().prepare(sql).get(...args) as Row | undefined;
const all = (sql: string, ...args: Arg[]) => db().prepare(sql).all(...args) as Row[];
const run = (sql: string, ...args: Arg[]) => db().prepare(sql).run(...args);

// ---------- Utenti e accessi ----------

/** Restituisce false se l'email è già registrata. Chi accede con Google o GitHub ha `passwordHash` vuoto. */
export function createUser(id: string, email: string, passwordHash: string): boolean {
  const inserted = run(
    'INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING',
    id, email, passwordHash, Date.now(),
  ).changes === 1;
  if (inserted) updateUser(id, { source: planOn() && isOwner(id) ? 'plan' : 'api' });
  return inserted;
}

export function findCredentials(email: string): { id: string; passwordHash: string } | null {
  const r = one('SELECT id, password_hash FROM users WHERE email = ?', email);
  return r ? { id: String(r.id), passwordHash: String(r.password_hash) } : null;
}

/** Il primo account creato: su un computer personale è chi ha installato Council. */
export function ownerId(): string | null {
  const r = one('SELECT id FROM users ORDER BY created_at, rowid LIMIT 1');
  return r ? String(r.id) : null;
}

/** Il proprietario: il primo account, oppure quello indicato in COUNCIL_OWNER. */
export function isOwner(userId: string): boolean {
  const chosen = process.env.COUNCIL_OWNER?.trim().toLowerCase();
  return (chosen ? findCredentials(chosen)?.id : ownerId()) === userId;
}

/** Gli abbonamenti valgono per chi li ha: gli altri account di Council usano le proprie chiavi. */
const planOn = () => process.env.COUNCIL_PLAN?.trim().toLowerCase() !== 'off';

export function getUser(id: string): User | null {
  const r = one('SELECT * FROM users WHERE id = ?', id);
  if (!r) return null;
  const keys: Record<Provider, KeyInfo | null> = { openai: null, anthropic: null };
  for (const p of Object.keys(keys) as Provider[]) keys[p] = getKeyInfo(id, p);
  const plan = planOn() && isOwner(id);
  // Nei vecchi database il metodo predefinito non era memorizzato. Se ci sono
  // chiavi salvate e il piano è indisponibile, serve una scelta prima di spendere.
  if (r.source == null && (plan || (!keys.openai && !keys.anthropic))) {
    updateUser(id, { source: plan ? 'plan' : 'api' });
  }
  return {
    email: String(r.email),
    demo: !!r.demo,
    onboarded: !!r.onboarded,
    showMetrics: !!r.show_metrics,
    look: (r.look && parseLook(JSON.parse(String(r.look)))) || DEFAULT_LOOK,
    source: plan && r.source !== 'api' ? 'plan' : 'api',
    canPlan: plan,
    apiConfirmationRequired: !plan && (r.source === 'plan' || (r.source == null && !!(keys.openai || keys.anthropic))),
    planElsewhere: planOn() && !plan,
    keys,
    hasPassword: r.password_hash !== '',
    socials: all('SELECT provider FROM identities WHERE user_id = ?', id).map((i) => i.provider as Social),
  };
}

export function updateUser(id: string, patch: Partial<Pick<User, 'demo' | 'onboarded' | 'showMetrics' | 'look'>> & { source?: Source }) {
  if (patch.demo !== undefined) run('UPDATE users SET demo = ? WHERE id = ?', +patch.demo, id);
  if (patch.onboarded !== undefined) run('UPDATE users SET onboarded = ? WHERE id = ?', +patch.onboarded, id);
  if (patch.showMetrics !== undefined) run('UPDATE users SET show_metrics = ? WHERE id = ?', +patch.showMetrics, id);
  if (patch.source) run('UPDATE users SET source = ? WHERE id = ?', patch.source, id);
  if (patch.look) run('UPDATE users SET look = ? WHERE id = ?', JSON.stringify(patch.look), id);
}

export function findIdentity(provider: Social, subject: string): string | null {
  const r = one('SELECT user_id FROM identities WHERE provider = ? AND subject = ?', provider, subject);
  return r ? String(r.user_id) : null;
}
/** Restituisce false se l'account esterno, o l'utente per quel provider, è già collegato. */
export function addIdentity(provider: Social, subject: string, userId: string): boolean {
  return (
    run(
      'INSERT INTO identities (provider, subject, user_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      provider,
      subject,
      userId,
    ).changes === 1
  );
}
export function removeIdentity(provider: Social, userId: string) {
  run('DELETE FROM identities WHERE provider = ? AND user_id = ?', provider, userId);
}

export function createLogin(tokenHash: string, userId: string, expiresAt: number) {
  run('DELETE FROM logins WHERE expires_at < ?', Date.now());
  run('INSERT INTO logins (token_hash, user_id, expires_at) VALUES (?, ?, ?)', tokenHash, userId, expiresAt);
}
export function findLogin(tokenHash: string): string | null {
  const r = one('SELECT user_id FROM logins WHERE token_hash = ? AND expires_at > ?', tokenHash, Date.now());
  return r ? String(r.user_id) : null;
}
export function deleteLogin(tokenHash: string) {
  run('DELETE FROM logins WHERE token_hash = ?', tokenHash);
}

// ---------- Chiavi API (già cifrate) ----------

// Nella stessa tabella stanno anche i collegamenti per lavorare nel cloud.
type KeyName = Provider | CloudKey;

export function getKeyInfo(userId: string, name: KeyName): KeyInfo | null {
  const r = one('SELECT last4, updated_at FROM api_keys WHERE user_id = ? AND provider = ?', userId, name);
  return r ? { last4: String(r.last4), updatedAt: Number(r.updated_at) } : null;
}
export function saveKeyRow(userId: string, provider: KeyName, secret: string, last4: string) {
  run(
    `INSERT INTO api_keys (user_id, provider, secret, last4, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, provider) DO UPDATE SET secret = excluded.secret, last4 = excluded.last4, updated_at = excluded.updated_at`,
    userId,
    provider,
    secret,
    last4,
    Date.now(),
  );
}
export function getKeyRow(userId: string, provider: KeyName): string | null {
  const r = one('SELECT secret FROM api_keys WHERE user_id = ? AND provider = ?', userId, provider);
  return r ? String(r.secret) : null;
}
export function deleteKeyRow(userId: string, provider: KeyName) {
  run('DELETE FROM api_keys WHERE user_id = ? AND provider = ?', userId, provider);
}

// ---------- Sessioni di chat ----------

const toChat = (r: Row): ChatSummary => ({
  id: String(r.id),
  title: String(r.title),
  config: JSON.parse(String(r.config)) as SessionConfig,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export function listChats(userId: string): ChatSummary[] {
  return all('SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC', userId).map(toChat);
}
/** Le query filtrano sempre per utente: nessuno può aprire sessioni altrui. */
export function getChat(userId: string, id: string): ChatSummary | null {
  const r = one('SELECT * FROM chats WHERE id = ? AND user_id = ?', id, userId);
  return r ? toChat(r) : null;
}
export function createChat(userId: string, id: string, title: string, config: SessionConfig): ChatSummary {
  const now = Date.now();
  run(
    'INSERT INTO chats (id, user_id, title, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    userId,
    title,
    JSON.stringify(config),
    now,
    now,
  );
  return { id, title, config, createdAt: now, updatedAt: now };
}
export function updateChat(id: string, patch: { title?: string; config?: SessionConfig; touch?: boolean }) {
  if (patch.title !== undefined) run('UPDATE chats SET title = ? WHERE id = ?', patch.title, id);
  if (patch.config) run('UPDATE chats SET config = ? WHERE id = ?', JSON.stringify(patch.config), id);
  if (patch.touch) run('UPDATE chats SET updated_at = ? WHERE id = ?', Date.now(), id);
}
export function deleteChat(id: string) {
  run('DELETE FROM chats WHERE id = ?', id);
}

// ---------- Domande e risposte ----------

/** Salva solo se la sessione esiste ancora: potrebbe essere stata eliminata mentre i modelli lavoravano. */
export function saveTurn(turn: Turn) {
  run(
    `INSERT INTO turns (id, chat_id, data, created_at)
     SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM chats WHERE id = ?)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
    turn.id,
    turn.chatId,
    JSON.stringify(turn),
    turn.createdAt,
    turn.chatId,
  );
}
export function deleteTurn(id: string) {
  run('DELETE FROM turns WHERE id = ?', id);
}
/** `live` restituisce lo stato aggiornato delle domande ancora in corso. */
export function listTurns(chatId: string, live: (id: string) => Turn | undefined): Turn[] {
  return all('SELECT data FROM turns WHERE chat_id = ? ORDER BY created_at, rowid', chatId).map((r) => {
    const turn = JSON.parse(String(r.data)) as Turn;
    if (turn.status !== 'running') return turn;
    // Era in corso ma nessuno la sta elaborando: il server è stato riavviato.
    return (
      live(turn.id) ?? {
        ...closeOpenSteps(turn),
        status: 'stopped',
        error: { code: 'stopped', message: 'Il server è stato riavviato prima della fine della discussione.' },
      }
    );
  });
}

// ---------- Bot ----------

/** Quando il bot deve svegliarsi: per un controllo o per il primo promemoria. */
function wakeAt(bot: Bot): number | null {
  if (!bot.active) return null;
  const times = bot.reminders.map((r) => r.at);
  if (bot.nextCheckAt !== null) times.push(bot.nextCheckAt);
  return times.length ? Math.min(...times) : null;
}

const toBot = (r: Row) => JSON.parse(String(r.data)) as Bot;

export function insertBot(userId: string, bot: Bot) {
  run(
    'INSERT INTO bots (id, user_id, data, wake_at, created_at) VALUES (?, ?, ?, ?, ?)',
    bot.id,
    userId,
    JSON.stringify(bot),
    wakeAt(bot),
    bot.createdAt,
  );
}
export function listBots(userId: string): Bot[] {
  return all('SELECT data FROM bots WHERE user_id = ? ORDER BY created_at, rowid', userId).map(toBot);
}
export function getBot(userId: string, id: string): Bot | null {
  const r = one('SELECT data FROM bots WHERE id = ? AND user_id = ?', id, userId);
  return r ? toBot(r) : null;
}
/** Per lo scheduler, che lavora per tutti gli utenti. */
export function findBot(id: string): { bot: Bot; userId: string } | null {
  const r = one('SELECT data, user_id FROM bots WHERE id = ?', id);
  return r ? { bot: toBot(r), userId: String(r.user_id) } : null;
}
/** Rilegge, modifica e salva in un colpo solo. Null se nel frattempo il bot è stato eliminato. */
export function patchBot(id: string, patch: Partial<Bot> | ((bot: Bot) => Partial<Bot>)): Bot | null {
  const found = findBot(id);
  if (!found) return null;
  const bot = { ...found.bot, ...(typeof patch === 'function' ? patch(found.bot) : patch) };
  run('UPDATE bots SET data = ?, wake_at = ? WHERE id = ?', JSON.stringify(bot), wakeAt(bot), id);
  return bot;
}
export function deleteBot(id: string) {
  run('DELETE FROM bots WHERE id = ?', id);
}
export function dueBots(now: number): string[] {
  return all('SELECT id FROM bots WHERE wake_at <= ? ORDER BY wake_at', now).map((r) => String(r.id));
}

export function saveEntry(botId: string, entry: BotEntry, unread = false) {
  run(
    `INSERT INTO bot_entries (id, bot_id, data, unread)
     SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM bots WHERE id = ?)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data, unread = excluded.unread`,
    entry.id,
    botId,
    JSON.stringify(entry),
    +unread,
    botId,
  );
}
/**
 * Consegna e rimozione sono indivisibili. Se il processo si chiude prima del
 * commit, lo scheduler ritrova il promemoria e lo riprende al prossimo avvio.
 */
export function deliverReminder(botId: string, entry: BotEntry, due: Bot['reminders']) {
  const d = db();
  const ids = new Set(due.map((r) => r.id));
  d.exec('BEGIN IMMEDIATE');
  try {
    const found = findBot(botId);
    if (found && found.bot.reminders.some((r) => ids.has(r.id))) {
      saveEntry(botId, entry, true);
      patchBot(botId, (b) => ({ reminders: b.reminders.filter((r) => !ids.has(r.id)) }));
    } else deleteEntry(entry.id);
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}

/** Le ultime righe della chat, dalla più vecchia. */
export function listEntries(botId: string, limit = 200): BotEntry[] {
  return all('SELECT data FROM bot_entries WHERE bot_id = ? ORDER BY seq DESC LIMIT ?', botId, limit)
    .map((r) => JSON.parse(String(r.data)) as BotEntry)
    .reverse();
}
export function deleteEntry(id: string) {
  run('DELETE FROM bot_entries WHERE id = ?', id);
}
export function countUnread(botId: string): number {
  return Number(one('SELECT COUNT(*) AS n FROM bot_entries WHERE bot_id = ? AND unread = 1', botId)?.n ?? 0);
}
export function markRead(botId: string) {
  run('UPDATE bot_entries SET unread = 0 WHERE bot_id = ? AND unread = 1', botId);
}

// ---------- Code ----------

/** Ciò che serve all'agente per riprendere il discorso. Non esce dal server. */
export interface AgentMemory {
  id: string;
  /** Nata con l'abbonamento: chi usa le chiavi API non può riprenderla, e viceversa. */
  plan?: boolean;
  /** Token già conteggiati: gli agenti comunicano sempre il totale della conversazione. */
  counted?: Usage;
  /** Quanti token rilegge a ogni passaggio, e quando l'ha fatto l'ultima volta. */
  size?: number;
  at?: number;
  /** Come `counted`, per il costo comunicato da Claude. */
  cost?: number;
}

const toSession = (r: Row): CodeSession => ({ ...JSON.parse(String(r.data)), id: String(r.id), updatedAt: Number(r.updated_at) });

export function listCodeSessions(userId: string): CodeSession[] {
  return all('SELECT * FROM code_sessions WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC', userId).map(toSession);
}
export function getCodeSession(userId: string, id: string): CodeSession | null {
  const r = one('SELECT * FROM code_sessions WHERE id = ? AND user_id = ?', id, userId);
  return r ? toSession(r) : null;
}
export function insertCodeSession(userId: string, s: CodeSession) {
  run(
    'INSERT INTO code_sessions (id, user_id, data, updated_at) VALUES (?, ?, ?, ?)',
    s.id,
    userId,
    JSON.stringify(s),
    s.updatedAt,
  );
}
export function saveCodeSession(s: CodeSession) {
  run('UPDATE code_sessions SET data = ?, updated_at = ? WHERE id = ?', JSON.stringify(s), s.updatedAt, s.id);
}
export function touchCodeSession(id: string) {
  run('UPDATE code_sessions SET updated_at = ? WHERE id = ?', Date.now(), id);
}
export function deleteCodeSession(id: string) {
  run('DELETE FROM code_sessions WHERE id = ?', id);
}
type Memories = Partial<Record<Provider, AgentMemory>>;

/** Ogni agente ha la sua memoria, anche quando lavorano insieme. */
export function getAgentMemories(id: string): Memories {
  const r = one('SELECT memory, data FROM code_sessions WHERE id = ?', id);
  if (!r?.memory) return {};
  const saved = JSON.parse(String(r.memory)) as Memories | AgentMemory;
  // Le prime sessioni avevano un solo agente e una sola memoria.
  return 'id' in saved ? { [(JSON.parse(String(r.data)) as CodeSession).config.provider]: saved } : saved;
}
export function setAgentMemory(id: string, provider: Provider, memory: AgentMemory | null) {
  const next = { ...getAgentMemories(id), [provider]: memory ?? undefined };
  run('UPDATE code_sessions SET memory = ? WHERE id = ?', JSON.stringify(next), id);
}

/** Come `saveTurn`: niente da salvare se la sessione è stata eliminata nel frattempo. */
export function saveCodeTask(task: CodeTask) {
  run(
    `INSERT INTO code_tasks (id, session_id, data)
     SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM code_sessions WHERE id = ?)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
    task.id,
    task.sessionId,
    JSON.stringify(task),
    task.sessionId,
  );
}
export function listCodeTasks(sessionId: string, live: (id: string) => CodeTask | undefined): CodeTask[] {
  return all('SELECT data FROM code_tasks WHERE session_id = ? ORDER BY seq', sessionId).map((r) => {
    const task = JSON.parse(String(r.data)) as CodeTask;
    if (task.status !== 'running') return task;
    return (
      live(task.id) ?? {
        ...closeTask(task),
        status: 'stopped',
        error: { code: 'stopped', message: 'Il server è stato riavviato prima della fine del lavoro.' },
      }
    );
  });
}

// ---------- Allegati ----------

// `owner` è la sessione, il bot o la sessione di Code a cui appartiene. È vuoto finché il messaggio non parte.

export function insertFile(userId: string, file: Attachment, bytes: number) {
  run(
    'INSERT INTO files (id, user_id, data, bytes, created_at) VALUES (?, ?, ?, ?, ?)',
    file.id,
    userId,
    JSON.stringify(file),
    bytes,
    Date.now(),
  );
}
export function getFile(userId: string, id: string): { file: Attachment; owner: string | null } | null {
  const r = one('SELECT data, owner FROM files WHERE id = ? AND user_id = ?', id, userId);
  return r ? { file: JSON.parse(String(r.data)), owner: r.owner ? String(r.owner) : null } : null;
}
export function assignFile(id: string, owner: string) {
  run('UPDATE files SET owner = ? WHERE id = ?', owner, id);
}
export function listFiles(owner: string): string[] {
  return all('SELECT id FROM files WHERE owner = ?', owner).map((r) => String(r.id));
}
export function deleteFileRow(id: string) {
  run('DELETE FROM files WHERE id = ?', id);
}
export function usedSpace(userId: string): number {
  return Number(one('SELECT COALESCE(SUM(bytes), 0) AS n FROM files WHERE user_id = ?', userId)?.n ?? 0);
}
/** Allegati più vecchi di `before` che non appartengono a nessuna conversazione. */
export function staleFiles(before: number): string[] {
  return all(
    `SELECT id FROM files WHERE created_at < ? AND (owner IS NULL OR (
       NOT EXISTS (SELECT 1 FROM chats WHERE id = owner)
       AND NOT EXISTS (SELECT 1 FROM bots WHERE id = owner)
       AND NOT EXISTS (SELECT 1 FROM code_sessions WHERE id = owner)))`,
    before,
  ).map((r) => String(r.id));
}

// ---------- Token usati ----------

/** Il giorno sul computer dove gira Council, come 2026-01-31. */
const dayOf = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const daysAgo = (n: number, now = new Date()) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));

export function addTokens(where: { userId: string; area: TokenArea; ref: string; provider: Provider }, u: Usage) {
  run(
    `INSERT INTO token_use (user_id, day, area, ref, provider, input, cache_read, cache_write, output)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET
       input = input + excluded.input,
       cache_read = cache_read + excluded.cache_read,
       cache_write = cache_write + excluded.cache_write,
       output = output + excluded.output`,
    where.userId,
    dayOf(new Date()),
    where.area,
    where.ref,
    where.provider,
    u.input,
    u.cacheRead,
    u.cacheWrite,
    u.output,
  );
}

const TOKEN_SUMS = 'SUM(input) AS input, SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write, SUM(output) AS output';

/** `ref` è la conversazione aperta: di quella si dà il totale da quando è nata. */
export function tokenReport(userId: string, ref: string | null): Pick<TokenReport, 'periods' | 'here'> {
  const since = (day: string) => {
    const table: TokenTable = { openai: {}, anthropic: {} };
    for (const r of all(`SELECT provider, area, ${TOKEN_SUMS} FROM token_use WHERE user_id = ? AND day >= ? GROUP BY provider, area`, userId, day)) {
      table[r.provider as Provider][r.area as TokenArea] = {
        input: Number(r.input),
        cacheRead: Number(r.cache_read),
        cacheWrite: Number(r.cache_write),
        output: Number(r.output),
      };
    }
    return table;
  };
  const use = { openai: 0, anthropic: 0 };
  if (ref) {
    for (const r of all(
      'SELECT provider, SUM(input + cache_read + cache_write + output) AS n FROM token_use WHERE user_id = ? AND ref = ? GROUP BY provider',
      userId,
      ref,
    )) {
      use[r.provider as Provider] = Number(r.n);
    }
  }
  return { periods: { today: since(daysAgo(0)), week: since(daysAgo(6)), month: since(daysAgo(29)) }, here: ref ? { id: ref, use } : null };
}

/** Ultima lettura dei limiti degli abbonamenti. Sono del computer, quindi del solo proprietario. */
interface SavedPlanUse {
  at: number;
  limits: PlanLimit[];
}
export function getPlanUse(provider: Provider): SavedPlanUse | null {
  const r = one('SELECT data FROM plan_use WHERE provider = ?', provider);
  return r ? (JSON.parse(String(r.data)) as SavedPlanUse) : null;
}
export function savePlanUse(provider: Provider, use: SavedPlanUse) {
  run('INSERT INTO plan_use (provider, data) VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET data = excluded.data', provider, JSON.stringify(use));
}
