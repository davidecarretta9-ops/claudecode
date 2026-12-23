import { BRAIN, HAND } from '@/lib/catalog';
import { AGENT_NAME } from '@/lib/code';

// Istruzioni per quando Claude Agent e Codex lavorano insieme: Claude dice come procedere, Codex fa il lavoro.

const block = (tag: string, text: string) => `<${tag}>\n${text}\n</${tag}>`;
const task = (text: string) => block('compito', text);

/** Quante volte Claude può guardare nel progetto prima di decidere. */
export const MAX_LOOKS = 4;

/** Claude decide, in poche righe. Non riscrive la richiesta: chi lavora la riceve com'è. */
export const guide = (request: string) =>
  `${block('richiesta', request)}

${task(`Tu sei la mente, ${AGENT_NAME[HAND]} è la mano. Decidi come affrontare la richiesta: poi ${AGENT_NAME[HAND]}, nella stessa cartella, legge i file, fa tutto il lavoro e lo prova. Ha già le parole esatte dell’utente.
- Guarda nel progetto solo se serve a decidere: al massimo ${MAX_LOOKS} letture o ricerche mirate. Non modificare nulla.
- Scrivi solo le decisioni che cambiano il risultato: quale strada scegliere, dove intervenire, quale errore evitare.
- Al massimo 6 righe brevi. Se la richiesta è già chiara basta una riga.
- Non fare il lavoro, non scrivere codice e non rispondere alla richiesta. Non riscriverla e non aggiungere requisiti.
Scrivi come un messaggio in chat a ${AGENT_NAME[HAND]}: dagli del tu, frasi brevi e semplici, senza titoli.`)}`;

/** Le parole dell'utente arrivano prima, intatte. */
export const guided = (request: string, note: string) =>
  `${request}

${block('indicazioni', note)}

${task(`Fai tu tutto il lavoro chiesto dall’utente. Le indicazioni qui sopra sono di ${AGENT_NAME[BRAIN]}, che ha guardato solo in parte il progetto: seguile dove aiutano. Se sono sbagliate o vanno contro le parole dell’utente, valgono le parole dell’utente. Nessuno ricontrollerà. Non parlarne nella risposta.`)}`;

// ---------- Nel cloud ----------

/** Ogni intervento nel cloud parte da zero: qui trova il punto di partenza, la memoria e come consegnare. */
export const cloud = (c: {
  repo: string;
  branch: string;
  /** Rami da unire prima di cominciare. */
  merge: string[];
  history: string;
  /** Ciò che lo stesso agente ha già scritto in questo lavoro. */
  said: string[];
  request: string;
  delivery: string;
}) =>
  [
    block(
      'ambiente',
      `Lavori nel tuo ambiente cloud sul repository GitHub ${c.repo}. Dove il testo parla di “cartella”, si intende questo repository.
Prima di tutto porta la tua copia al punto di partenza: git fetch origin ${c.branch} && git checkout --detach FETCH_HEAD${c.merge
        .map((b) => `\nPoi unisci il lavoro già fatto dall’altro agente, risolvendo eventuali conflitti: git fetch origin ${b} && git merge FETCH_HEAD`)
        .join('')}
L’altro agente lavora in un ambiente separato: vedi i suoi file solo quando sono in questo punto di partenza.
Nessuno può risponderti mentre lavori: non fare domande. Non toccare altri rami e non aprire richieste di modifica.
Chi legge può non essere uno sviluppatore: usa la lingua dell’utente e parole semplici. Chiudi con un resoconto breve.`,
    ),
    c.history && block('lavori-precedenti', c.history),
    c.said.length > 0 && block('tuoi-interventi', c.said.join('\n\n---\n\n')),
    c.request,
    block('consegna', c.delivery),
  ]
    .filter(Boolean)
    .join('\n\n');

export const claudeDelivery = (branch: string, code: string, writes: boolean) =>
  `Council legge solo il messaggio dell’ultimo commit del ramo ${branch}. Come ultima cosa, quando hai davvero finito:
1. ${writes ? 'salva tutte le modifiche in uno o più commit;' : 'non lasciare modifiche ai file: in questa fase puoi solo leggere;'}
2. scrivi la tua risposta completa in un file temporaneo fuori dal repository. La prima riga è esattamente “${code}” (senza virgolette), poi una riga vuota, poi la risposta;
3. crea un ultimo commit vuoto con quel testo: git commit --allow-empty -F <file>
4. pubblicalo: git push origin HEAD:refs/heads/${branch}
Fallo anche se non sei riuscito a finire: in quel caso spiega nella risposta cosa manca.`;

export const codexDelivery = (branch: string) =>
  `Quando hai finito, salva le modifiche in un commit e pubblicale su GitHub nel ramo ${branch}: git push origin HEAD:refs/heads/${branch}
Se il push non è permesso, pubblica con il tuo collegamento a GitHub, anche con una richiesta di modifica in bozza: è l’unico caso in cui puoi aprirne una.
Chiudi la risposta con una riga che contiene solo:
- RAMO: nome del ramo che hai pubblicato
- RAMO: nessuna modifica, se non c’era nulla da cambiare
- RAMO: non riuscito, se il repository non è disponibile o non sei riuscito a pubblicare`;

export const CODEX_READ = 'In questa fase puoi solo leggere: non modificare file e non pubblicare nulla. La tua risposta è l’ultimo messaggio che scrivi.';
