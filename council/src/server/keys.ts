import type { CloudKey } from '@/lib/cloud';
import type { Provider } from '@/lib/types';
import { decrypt, encrypt } from './crypto';
import { getKeyRow, saveKeyRow } from './db';

type KeyName = Provider | CloudKey;

const context = (userId: string, provider: KeyName) => `${userId}:${provider}`;

export function storeKey(userId: string, provider: KeyName, key: string, last4 = key.slice(-4)) {
  saveKeyRow(userId, provider, encrypt(key, context(userId, provider)), last4);
}

/** Null se la chiave manca o non è più decifrabile (ad esempio se è cambiato COUNCIL_SECRET). */
export function loadKey(userId: string, provider: KeyName): string | null {
  const row = getKeyRow(userId, provider);
  if (!row) return null;
  try {
    return decrypt(row, context(userId, provider));
  } catch {
    return null;
  }
}

/** Controllo veloce del formato, prima di chiamare il provider. */
export function keyFormatError(provider: Provider, key: string): string | null {
  if (provider === 'openai') {
    if (key.startsWith('sk-ant-')) return 'Questa è una chiave Anthropic: inseriscila nel riquadro di Claude.';
    if (!/^sk-\S{16,}$/.test(key)) return 'Una chiave OpenAI inizia con “sk-”. Controlla di averla copiata tutta.';
  } else if (!/^sk-ant-\S{16,}$/.test(key)) {
    return key.startsWith('sk-')
      ? 'Sembra una chiave OpenAI: inseriscila nel riquadro di ChatGPT.'
      : 'Una chiave Anthropic inizia con “sk-ant-”. Controlla di averla copiata tutta.';
  }
  return null;
}
