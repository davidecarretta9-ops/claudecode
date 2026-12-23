/** Saluti, ringraziamenti, conferme. */
const SMALL_TALK =
  /^(?:(?:ciao|salve|ehi|hey|hi|hello|buongiorno|buonasera|buonanotte|grazie(?: mille| tante)?|thanks|thank you|ok|okay|va bene|bene|perfetto|ottimo|sì|si|no|procedi|continua|vai)(?:[\s,.!…]|\p{Extended_Pictographic}|\uFE0F)*)+$/iu;
const STRAIGHTFORWARD = /^(?:che cos['’]è|cos['’]è|che significa|cosa significa|qual è|quanto fa|traduci|correggi la grammatica|definisci|what is|translate)\s/iu;
const REMINDER = /^(?:ricordami|avvisami|svegliami)\s/i;

/** Richieste in cui non c'è nulla da decidere: le fa subito chi lavora, senza passare da Claude. */
export function isSimple(text: string): boolean {
  const t = text.trim();
  return (t.length <= 60 && SMALL_TALK.test(t)) || (t.length <= 300 && REMINDER.test(t)) || (t.length <= 200 && STRAIGHTFORWARD.test(t));
}

/** Claude ha già deciso come procedere, in questa sessione? `split` in Chat, `brief` in Code. Conta solo se il lavoro è andato a buon fine. */
export const hasGuide = (past: { status: string; steps?: { role?: string; kind?: string; status: string }[] }[]) =>
  past.some((t) => t.status === 'done' && t.steps?.some((s) => s.status === 'done' && (s.role === 'split' || s.kind === 'brief')));

/**
 * Se Claude viene chiamato per questa richiesta. Vale la scelta dell'utente; altrimenti solo la prima volta in una sessione:
 * nelle richieste che seguono chi lavora sa già tutto, e Claude dovrebbe rileggerlo da capo.
 */
export const needsGuide = (text: string, files: number, past: Parameters<typeof hasGuide>[0], chosen?: boolean) =>
  chosen ?? (!hasGuide(past) && (files > 0 || !isSimple(text)));
