import { HttpError } from './http';

// GitHub fa da tavolo comune: gli agenti cloud ci mettono il lavoro, Council lo legge e lo riunisce.

const API = () => process.env.COUNCIL_GITHUB_API || 'https://api.github.com';

export interface Repo {
  /** `proprietario/nome` */
  name: string;
  /** Ramo principale. */
  base: string;
}

/** Errore di GitHub con il suo codice HTTP: chi chiama decide se è grave. */
export class GithubError extends HttpError {
  constructor(
    readonly github: number,
    message: string,
  ) {
    super(502, message);
  }
}

export const isRepo = (s: unknown): s is string => typeof s === 'string' && /^[\w-][\w.-]*\/[\w.-]+$/.test(s) && !/\/\.{1,2}$/.test(s);
/** I nomi finiscono nei comandi scritti agli agenti: si accettano solo quelli normali. */
export const isBranch = (s: unknown): s is string =>
  typeof s === 'string' && /^[\w][\w.\/+#@-]{0,199}$/.test(s) && !/\.\.|\/\/|@\{|\/$|\.$|\.lock$/.test(s);

function explain(status: number): string {
  if (status === 401) return 'GitHub non accetta più il token. Creane uno nuovo e collegalo dalle impostazioni.';
  if (status === 403 || status === 404) return 'GitHub non dà accesso a questo repository. Controlla che il token lo comprenda, con i permessi Contents e Pull requests in scrittura.';
  if (status === 429) return 'GitHub ha ricevuto troppe richieste. Riprova tra qualche minuto.';
  if (status >= 500) return 'GitHub ha un problema temporaneo. Riprova tra poco.';
  return 'GitHub ha rifiutato la richiesta.';
}

async function call(token: string, method: string, path: string, { body, accept, signal }: { body?: unknown; accept?: string; signal?: AbortSignal } = {}) {
  const timeout = AbortSignal.timeout(30_000);
  let res: Response;
  try {
    res = await fetch(`${API()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept ?? 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'council',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: 'no-store',
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new GithubError(0, 'Connessione con GitHub non riuscita. Controlla la rete e riprova.');
  }
  if (!res.ok) throw new GithubError(res.status, explain(res.status));
  return res;
}

const json = async <T>(...args: Parameters<typeof call>) => (await (await call(...args)).json()) as T;
/** Null se non esiste. */
const maybe = <T>(p: Promise<T>) =>
  p.catch((e: unknown) => {
    if (e instanceof GithubError && e.github === 404) return null;
    throw e;
  });
const at = (repo: string, rest = '') => `/repos/${repo}${rest}`;
const enc = encodeURIComponent;

export const checkToken = (token: string) => call(token, 'GET', '/user');

type RawRepo = { full_name: string; default_branch: string; archived?: boolean; permissions?: { push?: boolean } };

/** I repository in cui si può scrivere, dai più recenti. */
export async function listRepos(token: string): Promise<Repo[]> {
  const list = await json<RawRepo[]>(token, 'GET', '/user/repos?per_page=100&sort=pushed');
  return list.filter((r) => !r.archived && r.permissions?.push !== false).map((r) => ({ name: r.full_name, base: r.default_branch }));
}

export async function listBranches(token: string, repo: string): Promise<string[]> {
  const list = await json<{ name: string }[]>(token, 'GET', at(repo, '/branches?per_page=100'));
  return list.map((b) => b.name).filter((n) => isBranch(n) && !n.startsWith('claude/council-') && !n.startsWith('council/'));
}

export interface Head {
  sha: string;
  /** Messaggio dell'ultimo commit. */
  message: string;
}

/** Tutti i nomi dei rami, per riconoscere quelli nuovi. Null se sono troppi per leggerli tutti. */
export async function branchNames(token: string, repo: string, signal?: AbortSignal): Promise<Set<string> | null> {
  const names = new Set<string>();
  for (let page = 1; page <= 10; page++) {
    const list = await json<{ name: string }[]>(token, 'GET', at(repo, `/branches?per_page=100&page=${page}`), { signal });
    for (const b of list) names.add(b.name);
    if (list.length < 100) return names;
  }
  return null;
}

export async function branchHead(token: string, repo: string, branch: string, signal?: AbortSignal): Promise<Head | null> {
  const b = await maybe(json<{ commit: { sha: string; commit: { message: string } } }>(token, 'GET', at(repo, `/branches/${enc(branch)}`), { signal }));
  return b && { sha: b.commit.sha, message: b.commit.commit.message };
}

/** Le righe cambiate da un punto all'altro. Vuoto se sono uguali. */
export async function compare(token: string, repo: string, from: string, to: string, signal?: AbortSignal): Promise<string> {
  const res = await call(token, 'GET', at(repo, `/compare/${enc(from)}...${enc(to)}`), { accept: 'application/vnd.github.diff', signal });
  return (await res.text()).trim();
}

/** Porta il ramo su quel commit, creandolo se manca. Non sovrascrive mai modifiche di altri. */
export async function moveBranch(token: string, repo: string, branch: string, sha: string) {
  if (await branchHead(token, repo, branch)) await call(token, 'PATCH', at(repo, `/git/refs/heads/${branch}`), { body: { sha, force: false } });
  else await call(token, 'POST', at(repo, '/git/refs'), { body: { ref: `refs/heads/${branch}`, sha } });
}

export const dropBranch = (token: string, repo: string, branch: string) => maybe(call(token, 'DELETE', at(repo, `/git/refs/heads/${branch}`)));

export interface Pull {
  url: string;
  number: number;
  state: 'open' | 'merged' | 'closed';
}
type RawPull = { html_url: string; number: number; state: string; merged_at: string | null };
const toPull = (p: RawPull): Pull => ({ url: p.html_url, number: p.number, state: p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed' });

/** L'ultima richiesta di modifica nata da quel ramo. */
export async function findPull(token: string, repo: string, branch: string): Promise<Pull | null> {
  const list = await json<RawPull[]>(token, 'GET', at(repo, `/pulls?state=all&per_page=1&head=${enc(`${repo.split('/')[0]}:${branch}`)}`));
  return list[0] ? toPull(list[0]) : null;
}

export async function openPull(token: string, repo: string, pull: { title: string; body: string; head: string; base: string }): Promise<Pull> {
  const before = await findPull(token, repo, pull.head);
  if (before?.state === 'open') return before;
  return toPull(await json<RawPull>(token, 'POST', at(repo, '/pulls'), { body: pull }));
}
