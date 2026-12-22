/** Accessi esterni. I codici qui sotto sono gli unici messaggi che possono arrivare dall'indirizzo della pagina. */
export type Social = 'google' | 'github';
export const SOCIALS: Social[] = ['google', 'github'];
export const SOCIAL_NAME: Record<Social, string> = { google: 'Google', github: 'GitHub' };

export const isSocial = (v: unknown): v is Social => v === 'google' || v === 'github';

export const SOCIAL_NOTICE = {
  annullato: 'Accesso annullato.',
  scaduto: 'La richiesta di accesso è scaduta. Riprova.',
  errore: 'L’accesso esterno non è riuscito. Riprova tra poco.',
  configurazione: 'Google o GitHub hanno rifiutato la configurazione. Controlla ID e segreto nel file .env.local.',
  'email-non-verificata': 'Il tuo account esterno non ha un’email verificata. Verificala, poi riprova.',
  'email-esistente':
    'Esiste già un account con questa email. Accedi con la password, poi collega Google o GitHub dalle impostazioni.',
  'gia-usato': 'Questo account esterno è già collegato a un altro utente di Council.',
  collegato: 'Account collegato. Dalla prossima volta puoi usarlo per accedere.',
} as const;

export type NoticeCode = keyof typeof SOCIAL_NOTICE;
export const isNotice = (v: unknown): v is NoticeCode => typeof v === 'string' && Object.hasOwn(SOCIAL_NOTICE, v);
