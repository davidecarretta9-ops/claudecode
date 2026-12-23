import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { dataDir } from './db';

// L'agente riceve solo le variabili che servono: i segreti di Council non devono arrivare
// ai comandi che esegue. Le impostazioni personali di Claude Code e Codex restano fuori.
const PASS =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TERM|TMPDIR|TEMP|TMP|(HTTPS?|NO|ALL)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|SystemRoot|SystemDrive|ComSpec|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramFiles.*|ProgramData|windir|NVM_DIR|VOLTA_HOME|PNPM_HOME|JAVA_HOME|GOPATH|CARGO_HOME|RUSTUP_HOME)$/i;

export function agentEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && PASS.test(k)) env[k] = v;
  return { ...env, ...extra };
}

export const agentsDir = () => path.join(dataDir(), 'agents');

export function agentHome(name: string): string {
  const dir = path.join(agentsDir(), name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const home = (...parts: string[]) => path.join(/* turbopackIgnore: true */ homedir(), ...parts);

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || home('.claude');
const codexHome = () => process.env.CODEX_HOME || home('.codex');

/** Dove i programmi di Claude e Codex tengono l'accesso dell'utente. */
export const loginFiles = () => [
  path.join(/* turbopackIgnore: true */ claudeHome(), '.credentials.json'),
  path.join(/* turbopackIgnore: true */ codexHome(), 'auth.json'),
];
/** Dove tengono le conversazioni. */
export const planMemories = () => [
  path.join(/* turbopackIgnore: true */ claudeHome(), 'projects'),
  path.join(/* turbopackIgnore: true */ codexHome(), 'sessions'),
];

/**
 * La cartella privata di Council, tranne quella in cui la modalità piano di Claude Code salva il piano quando si usano le chiavi API.
 * I nomi fissi servono per ciò che ancora non c'è e nasce mentre l'agente lavora.
 */
export function privateButPlans(): string[] {
  const root = dataDir();
  const claude = path.join(agentsDir(), 'claude');
  const inside = (dir: string, open: string, ...always: string[]) =>
    [...new Set([...always, ...(existsSync(dir) ? readdirSync(dir) : [])])].filter((name) => name !== open).map((name) => path.join(dir, name));
  return [
    ...inside(root, 'agents', 'council.db', 'council.db-wal', 'council.db-shm', 'secret.key', 'files'),
    ...inside(agentsDir(), 'claude', 'codex'),
    ...inside(claude, 'plans', 'projects', 'sessions', 'file-history', 'backups', '.claude.json', '.credentials.json'),
  ];
}

/** Dove i programmi di installazione tengono ciò che scaricano. Solo quelle che esistono già. */
export const packageCaches = () =>
  ['.npm', '.cache', '.yarn', '.bun', '.cargo/registry', 'go/pkg', 'Library/Caches', 'Library/pnpm'].map((d) => home(d)).filter((d) => existsSync(d));

/** Chiavi e conversazioni di Council, più i posti dove di solito stanno le password: i comandi non le devono leggere. */
export const secretPlaces = () => [
  dataDir(),
  ...['.ssh', '.aws', '.gnupg', '.config/gcloud', '.netrc', '.npmrc', '.docker', '.kube'].map((d) => home(d)),
  ...loginFiles(),
];
