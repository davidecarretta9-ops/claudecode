import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { COMPANY_NAME, PROVIDER_NAME } from '@/lib/catalog';
import type { AppError, ErrorCode, Provider } from '@/lib/types';

/** Il modello ha rifiutato di rispondere: non è un errore di rete, è un esito della richiesta. */
export class RefusalError extends Error {}

/** Errore già tradotto per l'utente. */
export class CouncilError extends Error {
  constructor(readonly app: AppError) {
    super(app.message);
  }
}

/**
 * Problemi che solo l'utente può risolvere (chiave, credito, accesso al modello).
 * In questi casi la discussione si ferma subito, invece di spendere token per una
 * risposta a metà. Gli altri errori fanno proseguire con il modello che funziona.
 */
export const NEEDS_USER: ReadonlySet<ErrorCode> = new Set([
  'missing_key',
  'invalid_key',
  'forbidden',
  'no_credit',
  'model_unavailable',
  'too_long',
  'stopped',
]);

function codeOf(err: unknown): ErrorCode {
  if (err instanceof RefusalError) return 'refusal';
  if (err instanceof OpenAI.APIConnectionTimeoutError || err instanceof Anthropic.APIConnectionTimeoutError)
    return 'timeout';
  if (err instanceof OpenAI.APIConnectionError || err instanceof Anthropic.APIConnectionError) return 'network';

  if (!(err instanceof OpenAI.APIError) && !(err instanceof Anthropic.APIError)) {
    // Connessione caduta a metà risposta: fetch lancia un TypeError.
    return err instanceof TypeError ? 'network' : 'internal';
  }

  const type = err.type ?? '';
  const code = err instanceof OpenAI.APIError ? (err.code ?? '') : (err.errorCode ?? '');
  const message = err.message.toLowerCase();

  if (code === 'insufficient_quota' || type === 'insufficient_quota' || type === 'billing_error' || err.status === 402)
    return 'no_credit';
  // Anthropic segnala il credito esaurito anche come semplice 400: l'unico indizio è il testo.
  if (message.includes('credit balance')) return 'no_credit';
  if (err.status === 401 || type === 'authentication_error') return 'invalid_key';
  if (err.status === 403 || type === 'permission_error') return 'forbidden';
  if (err.status === 404 || type === 'not_found_error' || code === 'model_not_found') return 'model_unavailable';
  if (err.status === 429 || type === 'rate_limit_error' || code === 'rate_limit_exceeded') return 'rate_limit';
  if (err.status === 413 || type === 'request_too_large' || code === 'context_length_exceeded') return 'too_long';
  if (message.includes('prompt is too long')) return 'too_long';
  if (err.status === 408 || err.status === 504 || type === 'timeout_error') return 'timeout';
  if (code === 'invalid_prompt' || code.endsWith('_policy')) return 'refusal';
  if (err.status === 400 || err.status === 422) return 'bad_request';
  return 'overloaded'; // 5xx, 529 ed errori arrivati a flusso già iniziato
}

export function toAppError(err: unknown, provider: Provider): AppError {
  if (err instanceof CouncilError) return err.app;
  const code = codeOf(err);
  if (code === 'internal') console.error(err);
  return appError(code, provider, err instanceof Error ? err.message : '');
}

/** L'errore spiegato all'utente. `detail` è il messaggio originale del provider. */
export function appError(code: ErrorCode, provider: Provider, detail = ''): AppError {
  const name = PROVIDER_NAME[provider];
  const company = COMPANY_NAME[provider];
  const message: Record<ErrorCode, string> = {
    missing_key: `Manca la chiave API di ${company}. Aggiungila dalle impostazioni.`,
    invalid_key: `${company} non riconosce la chiave API. Aggiornala dalle impostazioni.`,
    forbidden: `La chiave API di ${company} non ha i permessi necessari per questa richiesta.`,
    no_credit: `Il credito API di ${company} è esaurito. Ricaricalo dal sito di ${company}, poi riprova.`,
    model_unavailable: `Il modello scelto non è disponibile per il tuo account ${company}. Scegline un altro nella configurazione.`,
    rate_limit: `${name} ha ricevuto troppe richieste in poco tempo. Aspetta un minuto e riprova.`,
    timeout: `${name} non ha risposto entro il tempo massimo.`,
    overloaded: `I server di ${company} hanno un problema temporaneo.`,
    network: `Connessione con ${company} non riuscita.`,
    refusal: `${name} ha scelto di non rispondere a questa richiesta.`,
    too_long: `La conversazione è troppo lunga per ${name}. Apri una nuova sessione.`,
    bad_request: `${company} ha rifiutato la richiesta: ${detail.slice(0, 300)}`,
    stopped: 'Discussione interrotta.',
    internal: `Errore imprevisto durante la risposta di ${name}.`,
  };
  return { code, message: message[code], provider };
}
