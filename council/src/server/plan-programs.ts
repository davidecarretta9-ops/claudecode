import type { SDKAssistantMessageError } from '@anthropic-ai/claude-agent-sdk';
import type { ThreadEvent } from '@openai/codex-sdk';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { COMPANY_NAME, PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import { PLAN_LOGIN, type PlanLinks, type PlanState } from '@/lib/plan';
import type { ErrorCode, Provider } from '@/lib/types';
import { agentEnv, agentHome } from './agent-env';
import { appError, CouncilError } from './errors';
import { HttpError } from './http';

// I programmi ufficiali di Claude e Codex, usati con l'accesso che l'utente ha fatto nel terminale.
// Council li avvia così come sono: non legge, non copia e non salva i dati di accesso.

const modules = (...parts: string[]) => path.join(/* turbopackIgnore: true */ process.cwd(), 'node_modules', ...parts);

const codexFile = () => process.env.COUNCIL_CODEX || modules('@openai', 'codex', 'bin', 'codex.js');

/** Il programma di Claude installato insieme alla sua libreria: cambia con il sistema operativo. */
function claudeFile(): string | null {
  if (process.env.COUNCIL_CLAUDE) return process.env.COUNCIL_CLAUDE;
  const dir = modules('@anthropic-ai');
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith('claude-agent-sdk-')) continue;
    for (const file of ['claude', 'claude.exe']) {
      const full = path.join(/* turbopackIgnore: true */ dir, name, file);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

// Niente chiavi API: vale solo l'accesso dell'utente, nella cartella dove i programmi lo tengono di solito.
const own = (name: string) => (process.env[name] ? { [name]: process.env[name] } : {}) as Record<string, string>;
const codexEnv = () => agentEnv(own('CODEX_HOME')) as NodeJS.ProcessEnv;
export const claudeEnv = () =>
  agentEnv({
    ...own('CLAUDE_CONFIG_DIR'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Le app collegate a claude.ai e i ricordi personali di Claude Code restano fuori da Council.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    // Un lavoro lasciato in sottofondo si perderebbe alla fine della risposta.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  });

/** Opzioni per avviare Claude con l'abbonamento tramite la sua libreria. */
export const claudePlanOptions = () => ({
  env: claudeEnv(),
  ...(process.env.COUNCIL_CLAUDE && { pathToClaudeCodeExecutable: process.env.COUNCIL_CLAUDE }),
});

/** Solo l'accesso con l'abbonamento: gli altri si pagano a consumo. */
const isPlanLogin = (apiKeySource: string | undefined) => !apiKeySource || apiKeySource === 'none' || apiKeySource === 'oauth';

/** Ultimo controllo, a sessione avviata e prima di mandare qualcosa al modello. */
export function assertPlanSession(apiKeySource: string) {
  if (isPlanLogin(apiKeySource)) return;
  forgetLogin('anthropic');
  throw new CouncilError({ code: 'invalid_key', provider: 'anthropic', message: loginMessage('anthropic', 'other') });
}

// ---------- Accesso ----------

const output = (file: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<{ ok: boolean; text: string }>((resolve) => {
    const child = execFile(file, args, { env, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (error, out, err) => resolve({ ok: !error, text: `${out}\n${err}` }));
    child.stdin?.end();
  });

export async function codexLogin(): Promise<PlanState> {
  if (!existsSync(codexFile())) return 'missing';
  const { ok, text } = await output(process.execPath, [codexFile(), 'login', 'status'], codexEnv());
  if (/logged in using chatgpt/i.test(text)) return 'ready';
  return ok && /logged in/i.test(text) ? 'other' : 'none';
}

export async function claudeLogin(): Promise<PlanState> {
  const file = claudeFile();
  if (!file) return 'missing';
  const script = /\.[cm]?js$/.test(file);
  const { text } = await output(script ? process.execPath : file, [...(script ? [file] : []), 'auth', 'status'], claudeEnv() as NodeJS.ProcessEnv);
  return claudeState(text);
}

/** Legge la risposta di `claude auth status`. */
export function claudeState(text: string): PlanState {
  try {
    const s = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
    if (!s.loggedIn) return 'none';
    const paid = !isPlanLogin(s.apiKeySource as string | undefined) || /api_?key|console/i.test(String(s.authMethod));
    return paid || (s.apiProvider ?? 'firstParty') !== 'firstParty' ? 'other' : 'ready';
  } catch {
    return 'none';
  }
}

const LOGIN: Record<Provider, () => Promise<PlanState>> = { anthropic: claudeLogin, openai: codexLogin };

// Il controllo avvia un programma: se è andato bene, per qualche minuto non si ripete.
const FRESH = 5 * 60_000;
const good = new Map<Provider, number>();
export const forgetLogin = (p: Provider) => void good.delete(p);

async function state(p: Provider): Promise<PlanState> {
  const s = await LOGIN[p]();
  if (s === 'ready') good.set(p, Date.now());
  else good.delete(p);
  return s;
}

export async function planLinks(): Promise<PlanLinks> {
  const [openai, anthropic] = await Promise.all([state('openai'), state('anthropic')]);
  return { openai, anthropic };
}

/** Avvisa prima di iniziare se manca un accesso. Non passa mai da solo alle chiavi API. */
export async function assertPlan(team: Provider[] = PROVIDERS): Promise<void> {
  const checked = await Promise.all(
    team.map(async (p) => (Date.now() - (good.get(p) ?? -Infinity) < FRESH ? 'ready' : await state(p))),
  );
  const at = checked.findIndex((s) => s !== 'ready');
  if (at >= 0) throw new HttpError(409, loginMessage(team[at], checked[at]));
}

function loginMessage(p: Provider, s: PlanState): string {
  const name = PROVIDER_NAME[p];
  if (s === 'missing') return `Il programma di ${name} non è installato. Esegui \`npm install\` nella cartella di Council e riavvia.`;
  const why =
    s === 'other' ? `${name} è collegato in un modo che si paga a consumo, non con l’abbonamento.` : `${name} non è collegato al tuo abbonamento.`;
  return `${why} Nel terminale, dalla cartella di Council, esegui ${PLAN_LOGIN[p]}, poi riprova.`;
}

// ---------- Errori ----------

export const CLAUDE_ERROR: Partial<Record<SDKAssistantMessageError, ErrorCode>> = {
  authentication_failed: 'invalid_key',
  oauth_org_not_allowed: 'forbidden',
  account_on_hold: 'forbidden',
  verification_required: 'forbidden',
  billing_error: 'no_credit',
  rate_limit: 'rate_limit',
  overloaded: 'overloaded',
  server_error: 'overloaded',
  model_not_found: 'model_unavailable',
};

/** Il limite dell'abbonamento, non un rallentamento di qualche secondo. */
const PLAN_LIMIT = /(?<!not your )(usage|session|weekly|opus|sonnet) limit|(hit|reached) your limit/i;

/** I programmi riportano gli errori come testo in inglese. */
export function codeFrom(message: string): ErrorCode {
  const m = message.toLowerCase();
  if (/not logged in|please run \/login|sign in|log ?in again|refresh token|unauthorized|token.{0,20}expired/.test(m)) return 'invalid_key';
  if (PLAN_LIMIT.test(m)) return 'rate_limit';
  if (/quota|credit balance|billing/.test(m)) return 'no_credit';
  if (/\b401\b|invalid.{0,3}api.key|incorrect api key|authentication/.test(m)) return 'invalid_key';
  if (/\b403\b|permission_error/.test(m)) return 'forbidden';
  if (/\b404\b|model.{0,20}not.{0,3}(found|exist|supported)|does not have access to model/.test(m)) return 'model_unavailable';
  if (/\b429\b|rate.limit/.test(m)) return 'rate_limit';
  if (/context.{0,10}(window|length)|prompt is too long/.test(m)) return 'too_long';
  if (/stream disconnected|error sending request|connection|network|econn|enotfound/.test(m)) return 'network';
  if (/\b5\d\d\b|overloaded/.test(m)) return 'overloaded';
  return 'internal';
}

/** Gli stessi errori delle API, ma chi usa l'abbonamento non ha chiavi o credito da sistemare. */
export function planError(provider: Provider, message: string, code = codeFrom(message)): CouncilError {
  const name = PROVIDER_NAME[provider];
  // Il testo originale dice quando il limite si azzera.
  const quote = message.trim() && ` Messaggio originale: “${message.replace(/\s+/g, ' ').trim().slice(0, 200)}”`;
  const text: Partial<Record<ErrorCode, string>> = {
    invalid_key: loginMessage(provider, 'none'),
    forbidden: `Il tuo abbonamento ${name} non permette questa richiesta.${quote}`,
    no_credit: `Il tuo abbonamento ${name} non risulta attivo, oppure l’uso incluso è finito. Controllalo sul sito di ${name}.`,
    model_unavailable: `Il modello scelto non è compreso nel tuo abbonamento ${name}. Scegline un altro nella configurazione.`,
    rate_limit: PLAN_LIMIT.test(message) ? `Hai raggiunto il limite di utilizzo del tuo abbonamento ${name}.${quote}` : undefined,
    internal: `Il programma di ${name} si è fermato.${quote || ' Riprova.'}`,
  };
  if (code === 'invalid_key') forgetLogin(provider);
  if (code === 'internal') console.error(COMPANY_NAME[provider], message);
  return new CouncilError(text[code] ? { code, provider, message: text[code] } : appError(code, provider, message));
}

// ---------- Codex ----------

const catalogs = new Map<string, Promise<string | null>>();

/**
 * Codex dà a ogni modello gli strumenti per programmare, anche se non può usarli: quasi 3.000 token a messaggio.
 * Per la Chat gli si passa la scheda del modello, presa dal programma installato, senza quegli strumenti.
 * Null se la scheda non c'è o non si legge: si usa quella normale.
 */
export function chatCatalog(model: string): Promise<string | null> {
  const known = catalogs.get(model);
  if (known) return known;
  const made = (async () => {
    const { text } = await output(process.execPath, [codexFile(), 'debug', 'models', '--bundled'], codexEnv());
    const all = JSON.parse(text.slice(text.indexOf('{"models"'), text.lastIndexOf('}') + 1)) as { models: { slug: string }[] };
    const found = all.models.find((m) => m.slug === model);
    if (!found) return null;
    const plain = { ...found, tool_mode: 'direct', shell_type: 'disabled', apply_patch_tool_type: null, experimental_supported_tools: [] };
    const file = path.join(/* turbopackIgnore: true */ agentHome('schede'), `${model.replace(/[^\w.-]/g, '')}.json`);
    writeFileSync(file, JSON.stringify({ models: [plain] }), { mode: 0o600 });
    return file;
  })().catch(() => null);
  catalogs.set(model, made);
  return made;
}

/** Un valore nel formato delle opzioni di Codex: le stringhe si scrivono come in JSON. */
export const setting = (key: string, value: string | number | boolean) => ['-c', `${key}=${JSON.stringify(value)}`];
export const without = (...features: string[]) => features.flatMap((f) => setting(`features.${f}`, false));

/** Fa una sola domanda al programma di Codex, senza avviare una conversazione. */
export async function codexRequest<T>(args: string[], method: string, params: unknown, cwd: string, signal: AbortSignal): Promise<T> {
  if (!existsSync(codexFile())) throw new Error('programma non installato');
  signal.throwIfAborted();
  const child = spawn(process.execPath, [codexFile(), 'app-server', ...args], { cwd, env: codexEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
  const stop = () => void child.kill();
  signal.addEventListener('abort', stop, { once: true });
  child.on('error', () => {}); // la lettura qui sotto finisce senza risposta
  child.stdin.on('error', () => {});
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'local_client', title: null, version: '1' }, capabilities: null } });
    for await (const line of createInterface({ input: child.stdout })) {
      let m: { id?: number; result?: T; error?: { message?: string } };
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.error) throw new Error(m.error.message?.slice(0, 200) || 'richiesta rifiutata');
      if (m.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method, params });
      } else if (m.id === 2) return m.result as T;
    }
    throw new Error('nessuna risposta');
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

/** Avvia `codex exec` e ne restituisce gli eventi. Se il programma si chiude senza aver finito, lancia ciò che ha detto. */
export async function* codexEvents(args: string[], prompt: string, cwd: string, signal: AbortSignal): AsyncGenerator<ThreadEvent> {
  if (!existsSync(codexFile())) throw new CouncilError({ code: 'internal', provider: 'openai', message: loginMessage('openai', 'missing') });
  signal.throwIfAborted();
  const child = spawn(process.execPath, [codexFile(), 'exec', ...args], { cwd, env: codexEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  let broken = '';
  let finished = false;
  child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
  child.stdin.on('error', () => {}); // si è chiuso prima di leggere: il motivo arriva da stderr
  const closed = new Promise<void>((resolve) => {
    child.once('error', (e) => {
      broken = e.message;
      resolve();
    });
    child.once('close', () => resolve());
  });
  // Prima un invito a fermarsi: Codex chiude i comandi in corso e avvisa il cloud.
  const stop = () => {
    child.kill('SIGINT');
    setTimeout(() => child.kill('SIGKILL'), 5000).unref();
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    child.stdin.end(prompt);
    for await (const line of createInterface({ input: child.stdout })) {
      let ev: ThreadEvent;
      try {
        ev = JSON.parse(line);
      } catch {
        continue; // un avviso, non un evento
      }
      finished ||= ev.type === 'turn.completed' || ev.type === 'turn.failed';
      yield ev;
    }
    await closed;
  } finally {
    signal.removeEventListener('abort', stop);
    if (child.exitCode === null && !child.killed) stop();
  }
  signal.throwIfAborted();
  if (!finished) throw new Error(broken || stderr.trim() || 'risposta incompleta');
}
