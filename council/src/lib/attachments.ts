// Allegati: immagini, audio, video e file. I limiti valgono sia nel browser sia sul server.

export type AttachmentKind = 'image' | 'audio' | 'video' | 'file';

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  /** Peso del file scelto dall'utente. */
  size: number;
  /** Durata, per audio e video. */
  seconds?: number;
  /** Fotogrammi estratti da un video, con il loro momento in secondi. */
  frames?: number[];
  /** C'è un testo da leggere: il contenuto di un documento oppure una trascrizione. */
  text?: boolean;
  /** Si può scaricare com'era in origine. */
  original?: boolean;
  /** Cosa manca, ad esempio l'audio di un video. */
  note?: string;
  /** Quanto pesa per i modelli: byte di immagini e PDF, numero di immagini, caratteri di testo. */
  load: Load;
  /** Costo della trascrizione, in dollari. */
  cost?: number;
  /** Preparato in modalità demo: la trascrizione è finta. */
  demo?: boolean;
}

export interface Load {
  bytes: number;
  images: number;
  chars: number;
}

const MB = 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
export const MAX_FILE = 20 * MB;
/** Audio e video restano nel browser: al server arrivano solo voce e fotogrammi. */
export const MAX_MEDIA = 500 * MB;
export const MAX_MEDIA_SECONDS = 60 * 60;
export const MAX_FRAMES = 20;
/** Oltre, un documento viene tagliato: sono circa 100 pagine fitte. */
export const MAX_TEXT = 300_000;
/**
 * Tetto per una singola richiesta ai modelli, compresi gli allegati dei messaggi precedenti.
 * OpenAI accetta 50 MB di file e Claude 100 immagini: si resta sotto a entrambi.
 */
export const MAX_LOAD: Load = { bytes: 30 * MB, images: 90, chars: 1_000_000 };

/** Audio inviato alla trascrizione: mono, 16 bit, 16 mila campioni al secondo. */
export const VOICE_RATE = 16_000;
export const MAX_VOICE = 12 * MB;
/** gpt-transcribe, dollari al minuto. */
export const VOICE_PRICE = 0.0045;

export const addLoad = (a: Load, b: Load): Load => ({
  bytes: a.bytes + b.bytes,
  images: a.images + b.images,
  chars: a.chars + b.chars,
});
export const loadOf = (list: Attachment[]) => list.reduce((sum, a) => addLoad(sum, a.load), { bytes: 0, images: 0, chars: 0 });
export const fits = (l: Load) => l.bytes <= MAX_LOAD.bytes && l.images <= MAX_LOAD.images && l.chars <= MAX_LOAD.chars;

/** Perché questi allegati non possono partire insieme, oppure null. */
export function attachmentsProblem(list: Attachment[]): string | null {
  if (list.length > MAX_ATTACHMENTS) return `Puoi allegare al massimo ${MAX_ATTACHMENTS} file per messaggio.`;
  const load = loadOf(list);
  if (load.images > MAX_LOAD.images) return 'Ci sono troppi video insieme. Mandali in più messaggi.';
  return fits(load) ? null : 'Gli allegati sono troppo pesanti insieme. Mandali in più messaggi.';
}

const EXTENSIONS: Record<Exclude<AttachmentKind, 'file'>, RegExp> = {
  image: /\.(jpe?g|png|gif|webp|avif|bmp|heic|heif)$/i,
  audio: /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/i,
  video: /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i,
};

export function kindOf(name: string, mime: string): AttachmentKind {
  // I disegni SVG sono testo; i file TypeScript per alcuni sistemi sono video, perché finiscono in .ts
  if (mime.startsWith('image/svg') || mime === 'video/mp2t') return 'file';
  for (const kind of ['image', 'audio', 'video'] as const) if (mime.startsWith(`${kind}/`)) return kind;
  if (mime && mime !== 'application/octet-stream') return 'file';
  for (const kind of ['image', 'audio', 'video'] as const) if (EXTENSIONS[kind].test(name)) return kind;
  return 'file';
}

/** Momenti da cui prendere i fotogrammi: uno ogni due secondi, distribuiti su tutto il video se è lungo. */
export function frameTimes(seconds: number): number[] {
  const n = Math.min(MAX_FRAMES, Math.max(4, Math.ceil(seconds / 2)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * seconds * 100) / n) / 100);
}

/** 75 → "1:15" */
export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte`;
  const [n, unit] = bytes < MB ? [bytes / 1024, 'KB'] : [bytes / MB, 'MB'];
  return `${n.toLocaleString('it-IT', { maximumFractionDigits: n < 10 ? 1 : 0 })} ${unit}`;
}

/** Cosa mandare ai modelli se l'utente ha solo allegato qualcosa. */
export const ONLY_FILES = 'Esamina gli allegati e dimmi cosa contengono di importante.';

export const fileUrl = (id: string, part: 'view' | 'original' | 'text' | number) =>
  `/api/files/${id}?part=${typeof part === 'number' ? `frame-${part}` : part}`;
