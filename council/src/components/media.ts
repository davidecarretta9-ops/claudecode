import { api } from '@/lib/api';
import {
  clock,
  frameTimes,
  MAX_FILE,
  MAX_MEDIA,
  MAX_MEDIA_SECONDS,
  VOICE_RATE,
  type Attachment,
  type AttachmentKind,
} from '@/lib/attachments';

// Prepara gli allegati nel browser: rimpicciolisce le immagini, ricava da un video fotogrammi e voce,
// divide le registrazioni lunghe. Così audio e video interi non lasciano il computer.

interface Job {
  signal: AbortSignal;
  onProgress: (text: string) => void;
}

const MAX_SIDE = 2000;
const FRAME_SIDE = 1024;
const TOO_BIG = 'È troppo grande: al massimo 20 MB.';

export async function prepare(file: File, kind: AttachmentKind, job: Job): Promise<Attachment> {
  const meta: Record<string, unknown> = { kind, name: file.name, size: file.size };
  const form = new FormData();
  if (kind === 'image') {
    job.onProgress('Preparo l’immagine');
    form.set('view', await shrink(file));
    if (file.size <= MAX_FILE) form.set('original', file);
  } else if (kind === 'file') {
    if (file.size > MAX_FILE) throw new Error(TOO_BIG);
    form.set('original', file);
  } else {
    if (file.size > MAX_MEDIA) throw new Error('È troppo grande: al massimo 500 MB.');
    await (kind === 'audio' ? addAudio(file, meta, job) : addVideo(file, meta, form, job));
  }
  job.signal.throwIfAborted();
  job.onProgress('Carico');
  form.set('meta', JSON.stringify(meta));
  return (await api.upload(form, job.signal)).file;
}

// ---------- Immagini ----------

function canvasOf(source: CanvasImageSource, width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Il browser non riesce a preparare l’immagine.'))), type, quality),
  );

/** Ridisegnandola si perdono anche i dati nascosti della foto, come il luogo dello scatto. */
async function shrink(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('Il browser non riesce ad aprire questa immagine. Salvala in JPEG o PNG.');
  });
  const { canvas, ctx } = canvasOf(image, image.width, image.height, MAX_SIDE);
  image.close();
  // Schermate e disegni restano nitidi in PNG; le foto pesano molto meno in JPEG.
  if (file.type !== 'image/jpeg') {
    const png = await encode(canvas, 'image/png');
    if (png.size < 2_500_000) return png;
  }
  ctx.globalCompositeOperation = 'destination-over'; // il JPEG non ha la trasparenza
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return encode(canvas, 'image/jpeg', 0.9);
}

// ---------- Audio ----------

async function addAudio(file: File, meta: Record<string, unknown>, job: Job) {
  job.onProgress('Apro l’audio');
  const voice = await decode(file, job).catch((e) => {
    job.signal.throwIfAborted();
    throw e instanceof TooLong ? e : new Error('Il browser non riesce ad aprire questo audio. Prova con MP3, M4A o WAV.');
  });
  meta.seconds = voice.length / VOICE_RATE;
  Object.assign(meta, await transcribe(voice, 5 * 60, job));
}

class TooLong extends Error {
  constructor() {
    super(`Dura troppo: al massimo ${MAX_MEDIA_SECONDS / 60} minuti.`);
  }
}

/** La durata, letta senza decodificare tutto. Null se il browser non sa dirla. */
async function lengthOf(file: File): Promise<number | null> {
  const url = URL.createObjectURL(file);
  const el = document.createElement('audio');
  try {
    el.preload = 'metadata';
    el.src = url;
    await until(el, 'loadedmetadata', 10_000);
    return Number.isFinite(el.duration) ? el.duration : null;
  } catch {
    return null;
  } finally {
    el.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/** Una sola traccia a bassa frequenza: per capire la voce basta, e pesa poco. */
async function decode(file: File, { signal }: Job): Promise<Float32Array> {
  if (((await lengthOf(file)) ?? 0) > MAX_MEDIA_SECONDS) throw new TooLong();
  signal.throwIfAborted();
  const audio = await new OfflineAudioContext(1, 1, VOICE_RATE).decodeAudioData(await file.arrayBuffer());
  if (audio.duration > MAX_MEDIA_SECONDS) throw new TooLong();
  const mix = audio.getChannelData(0);
  for (let c = 1; c < audio.numberOfChannels; c++) {
    const more = audio.getChannelData(c);
    for (let i = 0; i < mix.length; i++) mix[i] += more[i];
  }
  if (audio.numberOfChannels > 1) for (let i = 0; i < mix.length; i++) mix[i] /= audio.numberOfChannels;
  return mix;
}

/** Volume di un decimo di secondo. */
function loudness(voice: Float32Array, at: number): number {
  const end = Math.min(voice.length, at + VOICE_RATE / 10);
  let sum = 0;
  for (let i = at; i < end; i++) sum += voice[i] * voice[i];
  return Math.sqrt(sum / Math.max(1, end - at));
}

/** Divide la registrazione nei punti più silenziosi, per non tagliare le parole. Salta i pezzi muti. */
export function split(voice: Float32Array, seconds: number): { from: number; to: number }[] {
  const size = seconds * VOICE_RATE;
  const step = VOICE_RATE / 10;
  const pieces: { from: number; to: number }[] = [];
  for (let from = 0; from < voice.length; ) {
    let to = voice.length;
    if (to - from > size) {
      let quietest = Infinity;
      to = from + size;
      for (let at = from + Math.floor(size * 0.85); at < from + size; at += step) {
        const level = loudness(voice, at);
        if (level < quietest) [quietest, to] = [level, at];
      }
    }
    let heard = false;
    for (let at = from; at < to && !heard; at += step) heard = loudness(voice, at) > 0.003;
    if (heard) pieces.push({ from, to });
    from = to;
  }
  return pieces;
}

export function wav(voice: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + voice.length * 2));
  const word = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF');
  view.setUint32(4, 36 + voice.length * 2, true);
  word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_RATE, true);
  view.setUint32(28, VOICE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, voice.length * 2, true);
  for (let i = 0; i < voice.length; i++) {
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, voice[i])) * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

/** Trascrive pezzo per pezzo, tre alla volta, e segna il minuto in cui comincia ognuno. */
async function transcribe(voice: Float32Array, seconds: number, { signal, onProgress }: Job) {
  const pieces = split(voice, seconds);
  const texts: string[] = [];
  let cost = 0;
  let done = 0;
  let next = 0;
  const tell = () => onProgress(pieces.length > 1 ? `Ascolto, ${done} di ${pieces.length}` : 'Ascolto');
  // Se un pezzo fallisce si fermano anche gli altri: senza, si pagherebbe per nulla.
  const stop = new AbortController();
  const linked = AbortSignal.any([signal, stop.signal]);
  const worker = async () => {
    while (next < pieces.length) {
      const i = next++;
      const { from, to } = pieces[i];
      const res = await api.transcribe(wav(voice.subarray(from, to)), linked);
      cost += res.cost;
      done++;
      tell();
      if (res.text) texts[i] = pieces.length > 1 ? `[${clock(from / VOICE_RATE)}] ${res.text}` : res.text;
    }
  };
  if (pieces.length) tell();
  try {
    await Promise.all([worker(), worker(), worker()]);
  } catch (e) {
    stop.abort();
    throw e;
  }
  return { transcript: texts.filter(Boolean).join('\n\n'), cost };
}

// ---------- Video ----------

/** Aspetta un evento del lettore, ma non per sempre. */
function until(el: HTMLMediaElement, event: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (ok: boolean) => () => {
      clearTimeout(timer);
      el.removeEventListener(event, good);
      el.removeEventListener('error', bad);
      if (ok) resolve();
      else reject(new Error('Il browser non riesce ad aprire questo video. Prova con un MP4.'));
    };
    const [good, bad] = [finish(true), finish(false)];
    const timer = setTimeout(bad, ms);
    el.addEventListener(event, good);
    el.addEventListener('error', bad);
  });
}

async function addVideo(file: File, meta: Record<string, unknown>, form: FormData, job: Job) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  let seconds: number;
  try {
    job.onProgress('Apro il video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    await until(video, 'loadeddata', 30_000);
    if (!Number.isFinite(video.duration)) {
      // Le registrazioni dello schermo spesso non dicono quanto durano: andando in fondo si scopre.
      const found = until(video, 'durationchange', 15_000);
      video.currentTime = 1e8;
      await found;
    }
    seconds = video.duration;
    if (!video.videoWidth) throw new Error('Questo video non contiene immagini.');
    if (seconds > MAX_MEDIA_SECONDS) throw new TooLong();

    const times = frameTimes(seconds);
    for (const [i, t] of times.entries()) {
      job.signal.throwIfAborted();
      job.onProgress(`Guardo il video, ${i + 1} di ${times.length}`);
      const ready = until(video, 'seeked', 20_000);
      video.currentTime = t;
      await ready;
      form.append('frame', await encode(canvasOf(video, video.videoWidth, video.videoHeight, FRAME_SIDE).canvas, 'image/jpeg', 0.8));
    }
    meta.seconds = seconds;
    meta.times = times;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }

  job.onProgress('Apro l’audio');
  let voice: Float32Array;
  try {
    voice = await decode(file, job);
  } catch {
    job.signal.throwIfAborted();
    meta.note = 'Solo immagini: il video non ha audio, oppure il browser non riesce a leggerlo.';
    return;
  }
  try {
    // Pezzi brevi: ogni frase si può accostare ai fotogrammi dello stesso momento.
    Object.assign(meta, await transcribe(voice, 60, job));
  } catch (e) {
    job.signal.throwIfAborted();
    meta.note = `Solo immagini, senza audio. ${e instanceof Error ? e.message : ''}`.trim();
  }
}
