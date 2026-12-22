import type { CloudLinks } from '@/lib/cloud';
import type { CodeItem } from '@/lib/code';
import type { ErrorCode, Provider } from '@/lib/types';
import { agentHome } from './agent-env';
import { codexItem } from './code-agents';
import { getKeyInfo } from './db';
import { sleep } from './demo';
import { CouncilError } from './errors';
import { branchHead, GithubError } from './github';
import { HttpError } from './http';
import { codexEvents, codexLogin, planError } from './plan-programs';

// Le due strade ufficiali per usare gli abbonamenti da un'altra app:
// - Claude: un'attività creata dall'utente su claude.ai, che si avvia con il suo token. Non restituisce
//   la risposta: Claude la lascia nel messaggio dell'ultimo commit, su un ramo con un nome concordato.
// - Codex: il programma ufficiale, con l'accesso ChatGPT fatto dall'utente sul computer.

const POLL = () => Number(process.env.COUNCIL_CLOUD_POLL_MS) || 10_000;
const MAX_WAIT = () => Number(process.env.COUNCIL_CLOUD_TIMEOUT_MS) || 90 * 60_000;

const problem = (provider: Provider, code: ErrorCode, message: string) => new CouncilError({ code, provider, message });

export interface CloudCall {
  prompt: string;
  signal: AbortSignal;
  show: (item: CodeItem) => void;
}

// ---------- Claude ----------

export interface ClaudeTask {
  id: string;
  token: string;
}

/** Legge indirizzo e token dell'attività, anche se si incolla l'intero esempio mostrato da claude.ai. */
export function parseClaudeTask(text: string): ClaudeTask {
  const id = /\btrig_[A-Za-z0-9]+/.exec(text)?.[0];
  const token = /\bsk-ant-oat\d\d-[\w-]{16,}/.exec(text)?.[0];
  if (!id) throw new HttpError(400, 'Manca l’indirizzo dell’attività: contiene un codice che inizia con “trig_”.');
  if (!token) throw new HttpError(400, 'Manca il token dell’attività: inizia con “sk-ant-oat”.');
  return { id, token };
}

const FIRE_ERROR: Record<number, [ErrorCode, string]> = {
  400: ['bad_request', 'Claude non ha accettato il lavoro. Controlla su claude.ai che l’attività di Council sia attiva.'],
  401: ['invalid_key', 'Claude non riconosce il collegamento. Genera un nuovo token nell’attività e incollalo nelle impostazioni.'],
  403: ['forbidden', 'Il tuo account Claude non può avviare attività da un’altra app.'],
  404: ['invalid_key', 'L’attività di Claude non esiste più. Creane una nuova e collegala dalle impostazioni.'],
  429: ['rate_limit', 'Hai raggiunto il numero massimo di avvii di Claude per quest’ora. Riprova più tardi.'],
};

async function fire(task: ClaudeTask, text: string, signal: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${process.env.COUNCIL_CLAUDE_API || 'https://api.anthropic.com'}/v1/claude_code/routines/${task.id}/fire`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${task.token}`,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw problem('anthropic', 'network', 'Connessione con Claude non riuscita.');
  }
  if (!res.ok) {
    const [code, message] = FIRE_ERROR[res.status] ?? ['overloaded', 'I server di Claude hanno un problema temporaneo.'];
    throw problem('anthropic', code, message);
  }
  const { claude_code_session_url: url } = (await res.json()) as { claude_code_session_url?: string };
  return url && /^https:\/\/claude\.ai\//.test(url) ? url : 'https://claude.ai/code';
}

/** Righe aggiunte in automatico ai commit: non fanno parte della risposta. */
const TRAILER = /^(Co-Authored-By|Signed-off-by|Claude-Session|Generated with|🤖 Generated).*$/gim;

/** Avvia Claude nel cloud e aspetta la sua consegna sul ramo indicato. */
export async function claudeCloud(
  { prompt, signal, show }: CloudCall,
  { task, github, repo, branch, code }: { task: ClaudeTask; github: string; repo: string; branch: string; code: string },
): Promise<{ text: string; sha: string }> {
  const item: CodeItem = { id: 'cloud', status: 'running', kind: 'look', text: 'Lavora nel cloud di Claude' };
  show(item);
  const url = await fire(task, prompt, signal);
  show({ ...item, url });
  const until = Date.now() + MAX_WAIT();
  let failures = 0;
  while (Date.now() < until) {
    await sleep(POLL(), signal);
    try {
      const head = await branchHead(github, repo, branch, signal);
      failures = 0;
      // I commit intermedi non contano: il lavoro è finito quando compare il codice concordato.
      if (!head || head.message.split('\n')[0].trim() !== code) continue;
      show({ ...item, status: 'done', url });
      return { text: head.message.split('\n').slice(1).join('\n').replace(TRAILER, '').trim(), sha: head.sha };
    } catch (e) {
      signal.throwIfAborted();
      if (!(e instanceof GithubError)) throw e;
      // Un controllo andato male non ferma un lavoro lungo.
      if (e.github === 401 || ++failures >= 6) throw problem('anthropic', e.github === 401 ? 'invalid_key' : 'network', e.message);
    }
  }
  throw problem('anthropic', 'timeout', 'Claude non ha consegnato il lavoro in tempo. Apri la sua sessione per vedere cosa è successo.');
}

// ---------- Codex ----------

function codexProblem(message: string): CouncilError {
  if (/environment/i.test(message) && !/sign in|log in|limit/i.test(message)) {
    return problem('openai', 'bad_request', `Codex non trova l’ambiente cloud. Controlla il codice nelle opzioni della sessione. (${message.slice(0, 200)})`);
  }
  return planError('openai', message);
}

/** Avvia Codex nel cloud e ne segue il lavoro. Restituisce l'ultima risposta, con l'identificativo del passaggio che la contiene. */
export async function codexCloud({ prompt, signal, show }: CloudCall, env?: string): Promise<{ id: string; text: string }> {
  signal.throwIfAborted();
  show({ id: 'cloud', status: 'done', kind: 'look', text: 'Lavora nel cloud di Codex', url: 'https://chatgpt.com/codex' });
  const late = AbortSignal.timeout(MAX_WAIT());
  let failure = '';
  let last = { id: 'reply', text: '' };
  let finished = false;
  try {
    const args = ['--cloud', ...(env ? ['--env', env] : []), '--skip-git-repo-check', '--json', '-'];
    // In una cartella vuota: nel cloud i file arrivano da GitHub, non dal computer.
    for await (const ev of codexEvents(args, prompt, agentHome('cloud'), AbortSignal.any([signal, late]))) {
      if (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') {
        const item = codexItem('/', ev.item, ev.type === 'item.completed');
        if (item) show(item);
        if (item?.kind === 'text' && ev.type === 'item.completed') last = { id: item.id, text: item.text };
      } else if (ev.type === 'turn.completed') finished = true;
      else if (ev.type === 'turn.failed') failure = ev.error.message;
      else if (ev.type === 'error') failure = ev.message;
    }
  } catch (e) {
    signal.throwIfAborted();
    if (late.aborted) {
      throw problem('openai', 'timeout', 'Codex non ha consegnato il lavoro in tempo. Aprilo su chatgpt.com/codex per vedere cosa è successo.');
    }
    if (e instanceof CouncilError) throw e;
    failure ||= e instanceof Error ? e.message : '';
  }
  if (finished) return last;
  throw codexProblem(failure);
}

export async function cloudLinks(userId: string): Promise<CloudLinks> {
  return { github: getKeyInfo(userId, 'github'), claude: getKeyInfo(userId, 'claude-cloud'), codex: await codexLogin() };
}
