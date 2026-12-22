// Come due modelli si dividono un lavoro. Vale per Chat e per Code.

import type { Provider } from './types';

export interface Part {
  provider: Provider;
  title: string;
  /** Solo in Code: file o cartelle che questa parte crea o modifica. */
  files?: string[];
}

export interface Split {
  parts: Part[];
  /** Chi deve finire prima che l'altro cominci. Assente se possono lavorare nello stesso momento. */
  first?: Provider;
  /** Falso se un controllo costerebbe più di quanto serve: una modifica piccola, una domanda facile. */
  check?: false;
  /** Solo in Chat: il testo è già la risposta. */
  ready?: true;
}

const MAX_PARTS = 12;
const OPEN = /\n*(?:```\w*\s*)?<divisione>/i;

const who = (v: unknown): Provider | undefined =>
  typeof v !== 'string' ? undefined : /claude/i.test(v) ? 'anthropic' : /codex|gpt/i.test(v) ? 'openai' : undefined;

/** Percorso confrontabile: relativo, senza `./` e senza barra finale. Maiuscole ignorate, come su Mac e Windows. */
const normal = (file: string) =>
  file.trim().replaceAll('\\', '/').replace(/\/(\*\*?)?$/, '').replace(/^(\.\/)+/, '').toLowerCase();

/** Il testo senza il blocco finale, che è scritto per Council e non per chi legge. Funziona anche a metà scrittura. */
export function withoutSplit(text: string): string {
  const at = text.search(OPEN);
  return (at < 0 ? text : text.slice(0, at)).trimEnd();
}

/** Legge il blocco `<divisione>{…}</divisione>`. Null se manca o non si capisce. */
export function parseSplit(text: string): Split | null {
  const start = text.search(OPEN);
  if (start < 0) return null;
  const body = text.slice(start);
  const json = body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1);
  let raw: { parti?: unknown; prima?: unknown; controllo?: unknown; pronta?: unknown };
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(raw?.parti)) return null;
  const parts: Part[] = [];
  for (const p of raw.parti as Record<string, unknown>[]) {
    const provider = who(p?.chi);
    // Una parte senza padrone andrebbe persa: meglio nessuna divisione che una sbagliata.
    if (!provider || typeof p.cosa !== 'string' || !p.cosa.trim()) return null;
    const files = Array.isArray(p.file) ? p.file.filter((f): f is string => typeof f === 'string' && !!f.trim()) : [];
    parts.push({ provider, title: p.cosa.trim().slice(0, 300), ...(files.length && { files: files.slice(0, 50).map((f) => f.trim()) }) });
  }
  if (parts.length > MAX_PARTS) return null;
  const first = who(raw.prima);
  return { parts, ...(first && { first }), ...(raw.controllo === false && { check: false as const }), ...(raw.pronta === true && { ready: true as const }) };
}

export const partsOf = (split: Split, provider: Provider) => split.parts.filter((p) => p.provider === provider);
export const filesOf = (split: Split, provider: Provider) => partsOf(split, provider).flatMap((p) => p.files ?? []);

/** Vero se ognuno dei due ha qualcosa da fare. */
export const isShared = (split: Split | null): split is Split =>
  !!split && new Set(split.parts.map((p) => p.provider)).size === 2;

/** Se non hanno detto come dividersi, o tutto era finito a uno solo: due compiti che vanno bene per qualsiasi lavoro. */
export const evenSplit = (lead: Provider, mine: string, theirs: string): Split => ({
  parts: [
    { provider: lead, title: mine },
    { provider: lead === 'openai' ? 'anthropic' : 'openai', title: theirs },
  ],
});

/** Vero se il file è tra quelli indicati, o dentro una delle cartelle indicate. */
export function covers(files: string[], file: string): boolean {
  const f = normal(file);
  return files.some((x) => {
    const n = normal(x);
    return !n || n === '.' || f === n || f.startsWith(`${n}/`);
  });
}

/**
 * Chi comincia, se non possono lavorare nello stesso momento: uno aspetta l'altro,
 * toccano gli stessi file, oppure non hanno detto quali.
 */
export function turnOrder(split: Split, fallback: Provider): Provider | null {
  if (split.first) return split.first;
  const [a, b] = (['openai', 'anthropic'] as const).map((p) => filesOf(split, p));
  const unknown = split.parts.some((p) => !p.files);
  const clash = a.some((f) => covers(b, f)) || b.some((f) => covers(a, f));
  return unknown || clash ? fallback : null;
}
