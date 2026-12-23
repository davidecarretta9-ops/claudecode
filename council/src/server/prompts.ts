import { BRAIN, HAND, PROVIDER_NAME } from '@/lib/catalog';
import type { Provider } from '@/lib/types';

// Tutto ciò che Council aggiunge alle parole dell'utente. I modelli lavorano con le loro istruzioni, i loro strumenti
// e lo sforzo scelto dall'utente: qui ci sono solo le frasi che servono a passare un messaggio dall'uno all'altro.

/** A chi decide: dice solo chi farà il lavoro. */
export const handOver = (worker = PROVIDER_NAME[HAND]) => `Decidi come procedere: il lavoro lo fa ${worker}.`;

/** A chi lavora, dopo le parole dell'utente. */
export const received = (note: string, from = PROVIDER_NAME[BRAIN]) => `${from} propone di procedere così:\n\n${note}`;

const answerOf = (p: Provider, text: string) => `${PROVIDER_NAME[p]} ha risposto così:\n\n${text}`;

export const compare = (other: Provider, answer: string) => `${answerOf(other, answer)}\n\nCosa ne pensi?`;
export const findFlaws = (author: Provider, answer: string) => `${answerOf(author, answer)}\n\nCosa c’è di sbagliato?`;
/** A chi ha già risposto, con ciò che l'altro ne pensa. */
export const conclude = (other: Provider, opinion: string) => `${PROVIDER_NAME[other]} della tua risposta dice:\n\n${opinion}\n\nScrivi la risposta finale.`;
/** Come sopra, se l'altro ha dato solo una sua risposta. */
export const merge = (other: Provider, answer: string) => `${answerOf(other, answer)}\n\nScrivi la risposta finale.`;
