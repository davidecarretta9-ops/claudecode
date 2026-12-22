import type { NoticeCode, Social } from '@/lib/social';

export const OAUTH_COOKIE = 'council_oauth';

/** Ciò che serve ricordare tra l'andata e il ritorno, in un cookie non leggibile dalla pagina. */
export interface Pending {
  provider: Social;
  state: string;
  verifier: string;
  /** Utente a cui collegare l'account, se la richiesta parte dalle impostazioni. */
  link?: string;
}

export function readPending(raw: string | undefined): Pending | null {
  try {
    const p = JSON.parse(raw ?? '') as Pending;
    return p.state && p.verifier ? p : null;
  } catch {
    return null;
  }
}

/** Torna all'app, con un eventuale messaggio da mostrare. */
export const backTo = (notice?: NoticeCode) =>
  new Response(null, { status: 303, headers: { Location: notice ? `/?accesso=${notice}` : '/' } });
