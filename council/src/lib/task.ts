/** Saluti, ringraziamenti, conferme. */
const SMALL_TALK =
  /^(?:(?:ciao|salve|ehi|hey|hi|hello|buongiorno|buonasera|buonanotte|grazie(?: mille| tante)?|thanks|thank you|ok|okay|va bene|bene|perfetto|ottimo|sì|si|no|procedi|continua|vai)(?:[\s,.!…]|\p{Extended_Pictographic}|\uFE0F)*)+$/iu;
const REMINDER = /^(?:ricordami|avvisami|svegliami)\s/i;

/** Richieste in cui non c'è nulla da decidere: le fa subito chi lavora, senza passare da Claude. */
export function isSimple(text: string): boolean {
  const t = text.trim();
  return (t.length <= 60 && SMALL_TALK.test(t)) || (t.length <= 300 && REMINDER.test(t));
}
