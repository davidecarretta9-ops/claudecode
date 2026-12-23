import OpenAI, { toFile } from 'openai';
import { VOICE_PRICE, VOICE_RATE } from '@/lib/attachments';
import { getUser } from './db';
import { toAppError } from './errors';
import { HttpError } from './http';
import { CONFIRM_API } from '@/lib/plan';
import { loadKey } from './keys';

const DEMO_TEXT = 'Esempio di trascrizione: in modalità demo l’audio non viene ascoltato.';

/** Trascrive un pezzo di registrazione. Claude non ascolta l'audio: con il testo lavorano entrambi sulla stessa cosa. */
export async function transcribe(userId: string, wav: Buffer, signal: AbortSignal): Promise<{ text: string; cost: number }> {
  if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') {
    throw new HttpError(400, 'Audio non valido.');
  }
  const user = getUser(userId);
  if (user?.demo) return { text: DEMO_TEXT, cost: 0 };
  // I programmi degli abbonamenti non ascoltano l'audio. Una chiave salvata non si usa di nascosto.
  if (user?.source === 'plan') throw new HttpError(409, 'Con gli abbonamenti Council non può trascrivere l’audio: serve una chiave API di OpenAI.');
  if (user?.apiConfirmationRequired) throw new HttpError(409, CONFIRM_API);
  const apiKey = loadKey(userId, 'openai');
  if (!apiKey) throw new HttpError(409, 'Per capire l’audio serve la chiave API di OpenAI. Aggiungila dalle impostazioni.');
  try {
    const { text } = await new OpenAI({ apiKey, timeout: 180_000 }).audio.transcriptions.create(
      { file: await toFile(wav, 'audio.wav', { type: 'audio/wav' }), model: 'gpt-transcribe', response_format: 'json' },
      { signal },
    );
    const seconds = (wav.length - 44) / 2 / VOICE_RATE;
    return { text: text.trim(), cost: (seconds / 60) * VOICE_PRICE };
  } catch (e) {
    const app = toAppError(e, 'openai');
    throw new HttpError(
      502,
      app.code === 'model_unavailable' ? 'La tua chiave OpenAI non può usare la trascrizione dell’audio.' : app.message,
    );
  }
}
