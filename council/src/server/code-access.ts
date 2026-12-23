import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { clip } from '@/lib/code';
import { getUser, isOwner, ownerId } from './db';
import { HttpError } from './http';

// La modalità Code fa lavorare un programma sul computer dove gira Council: chi la usa può
// modificarne i file. Per questo è riservata al proprietario e, salvo scelta esplicita, si apre
// solo dal computer stesso. Chi si registra da un altro dispositivo della rete resta fuori.

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** Motivo per cui la modalità Code non è disponibile, oppure null se lo è. */
export function codeBlocked(userId: string, headers: Pick<Headers, 'get'>): string | null {
  const setting = process.env.COUNCIL_CODE?.trim().toLowerCase();
  if (setting === 'off') return 'La modalità Code è disattivata su questo server.';
  const hosts = [headers.get('host'), headers.get('x-forwarded-host')].filter((h) => h !== null);
  if (setting !== 'on' && !(hosts.length && hosts.every((h) => LOCAL.test(h)))) {
    return 'Per sicurezza la modalità Code funziona solo sul computer dove gira Council, dall’indirizzo http://localhost.';
  }
  if (!isOwner(userId)) {
    const first = ownerId();
    const email = process.env.COUNCIL_OWNER?.trim().toLowerCase() || (first && getUser(first)?.email) || '';
    return `La modalità Code può modificare i file del computer, quindi è riservata al proprietario di Council: ${maskEmail(email)}. Accedi con quell’account, oppure indica il tuo in COUNCIL_OWNER (vedi il README).`;
  }
  return null;
}

export const maskEmail = (email: string) => email.replace(/^(.)[^@]*(@.*)$/, '$1…$2');

export function assertCode(req: Request, userId: string) {
  const reason = codeBlocked(userId, req.headers);
  if (reason) throw new HttpError(403, reason);
}

/** Le cartelle si scelgono dentro la cartella personale, o dentro quella indicata in COUNCIL_CODE_ROOT. */
export const codeRoot = () => realpathSync(/* turbopackIgnore: true */ process.env.COUNCIL_CODE_ROOT || homedir());

// Cartelle personali con dati di sistema e delle app, non progetti.
const PRIVATE = new Set(['Library', 'AppData', 'Applications']);

function locate(raw: string): string {
  const root = codeRoot();
  let real: string;
  try {
    // Percorso reale: un collegamento non può portare fuori dalla cartella personale.
    real = realpathSync(/* turbopackIgnore: true */ path.resolve(root, raw));
    if (!statSync(real).isDirectory()) throw new Error();
  } catch {
    throw new HttpError(400, 'La cartella non esiste più oppure Council non può leggerla.');
  }
  const parts = path.relative(root, real).split(path.sep);
  if (parts[0] === '..' || path.isAbsolute(parts[0])) {
    throw new HttpError(400, `Scegli una cartella dentro ${root}.`);
  }
  if (parts[0] && (parts.some((p) => p.startsWith('.')) || PRIVATE.has(parts[0]))) {
    throw new HttpError(400, 'Questa cartella contiene dati riservati o di sistema. Scegline un’altra.');
  }
  return real;
}

/** Cartella di lavoro verificata. L'intera cartella personale non va bene: contiene troppo. */
export function workFolder(raw: string): string {
  const real = locate(raw);
  if (real === codeRoot()) throw new HttpError(400, 'Scegli una cartella più precisa, ad esempio quella del progetto.');
  return real;
}

export interface FolderList {
  path: string;
  /** Null quando non si può salire oltre. */
  parent: string | null;
  usable: boolean;
  /** Con Git le modifiche si possono rivedere e annullare. */
  git: boolean;
  folders: string[];
}

export async function browse(raw: string | null): Promise<FolderList> {
  const root = codeRoot();
  const here = raw ? locate(raw) : root;
  const entries = await readdir(here, { withFileTypes: true }).catch(() => {
    throw new HttpError(403, 'Il sistema non permette a Council di leggere questa cartella.');
  });
  return {
    path: here,
    parent: here === root ? null : path.dirname(here),
    usable: here !== root,
    git: insideGit(here),
    folders: entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
      .filter((e) => here !== root || !PRIVATE.has(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'it')),
  };
}

function insideGit(folder: string): boolean {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const git = path.join(dir, '.git');
    // Codex può lasciare una cartella `.git` vuota: per Git non conta. Nei worktree invece `.git` è un file.
    if (existsSync(path.join(git, 'HEAD')) || statSync(git, { throwIfNoEntry: false })?.isFile()) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

const exec = promisify(execFile);
const MAX_NEW_FILES = 30;

/** Tutte le modifiche non ancora salvate in Git, comprese quelle fatte prima dall'utente. Null se la cartella non usa Git. */
export async function pendingChanges(folder: string): Promise<string | null> {
  if (!insideGit(folder)) return null;
  const git = async (args: string[], okCodes = [0]) => {
    try {
      // La configurazione della cartella non deve poter avviare altri programmi.
      const safe = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args];
      return (await exec('git', safe, { cwd: folder, maxBuffer: 20_000_000, timeout: 20_000 })).stdout;
    } catch (e) {
      const { code, stdout } = e as { code?: number; stdout?: string };
      if (typeof code === 'number' && okCodes.includes(code)) return stdout ?? '';
      throw e;
    }
  };
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--relative'];
  try {
    const saved = await git(['rev-parse', '--verify', '-q', 'HEAD'], [0, 1]);
    const parts = saved
      ? [await git([...diff, 'HEAD', '--', '.'])]
      : [await git([...diff, '--cached', '--', '.']), await git([...diff, '--', '.'])];
    const fresh = (await git(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
    for (const file of fresh.slice(0, MAX_NEW_FILES)) {
      parts.push(await git([...diff, '--no-index', '--', '/dev/null', file], [0, 1]));
    }
    if (fresh.length > MAX_NEW_FILES) parts.push(`… e altri ${fresh.length - MAX_NEW_FILES} file nuovi`);
    return clip(parts.filter(Boolean).join('\n'), 200_000);
  } catch (e) {
    console.error(e);
    throw new HttpError(500, 'Non riesco a leggere le modifiche con Git.');
  }
}
