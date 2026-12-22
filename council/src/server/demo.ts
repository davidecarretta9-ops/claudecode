import { DEMO_QUESTION } from '@/lib/demo-question';
import type { Provider } from '@/lib/types';
import type { Caller, CallRequest } from './providers';

// Modalità demo: testi già scritti, mostrati con il ritmo di una risposta vera.
// Passa dallo stesso motore dei modelli reali, quindi mostra il flusso autentico.

const LUA = `\`\`\`lua
-- KEYS[1] = secchiello del cliente
-- ARGV[1] = capacità, ARGV[2] = gettoni ricaricati al secondo
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1e6
local cap, rate = tonumber(ARGV[1]), tonumber(ARGV[2])

local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or cap
local ts = tonumber(b[2]) or now

tokens = math.min(cap, tokens + math.max(0, now - ts) * rate)
local ok = tokens >= 1
if ok then tokens = tokens - 1 end

redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], math.ceil(cap / rate * 1000) + 1000)

-- consentita (1/0), millisecondi da aspettare prima di riprovare
return { ok and 1 or 0, ok and 0 or math.ceil((1 - tokens) / rate * 1000) }
\`\`\``;

const FIXED_WINDOW = `**Interpretazione.** Serve un contatore condiviso tra più server, veloce e con limiti per cliente.

**Proposta: finestra fissa su Redis**

1. Chiave \`rl:{cliente}:{minuto}\`.
2. A ogni richiesta \`INCR\`, poi \`EXPIRE\` a 60 secondi se il contatore vale 1.
3. Se il contatore supera il limite, risposta \`429\`.

Il costo è di una o due operazioni Redis per richiesta: 20.000 al secondo sono alla portata di un solo nodo.

**Meno sicuro di:** comportamento al cambio di minuto e cosa fare se Redis non risponde.`;

const SLIDING_LOG = `**Interpretazione.** Il vincolo decisivo è “senza errori ai bordi”: esclude i contatori che si azzerano a orario fisso.

**Proposta: registro scorrevole**

- Un sorted set per cliente, con un elemento per ogni richiesta e il timestamp come punteggio.
- A ogni richiesta: elimina gli elementi più vecchi della finestra, conta, aggiungi.
- Tutto in uno script Lua, così l’operazione è atomica.
- I limiti per cliente stanno in una tabella di configurazione tenuta in memoria per 30 secondi.

**Meno sicuro di:** memoria occupata dai clienti con limiti molto alti.`;

interface Script {
  split: string;
  agree: string;
  part: string | Record<Provider, string>;
  check: string;
  analysis: string | Record<Provider, string>;
  critique: string | Record<Provider, string>;
  criteria: string;
  review: [string, string];
  revision: string;
  synthesis: string;
}

const divided = (plan: string, parts: Record<Provider, string>, controllo = true) =>
  `${plan}\n\n<divisione>\n${JSON.stringify({
    parti: [
      { chi: 'ChatGPT', cosa: parts.openai },
      { chi: 'Claude', cosa: parts.anthropic },
    ],
    prima: null,
    controllo,
  })}\n</divisione>`;

const RATE_LIMITER: Script = {
  split: divided(
    `**Interpretazione.** Serve un limite per cliente, preciso anche ai bordi, condiviso tra più server.

**Scelta comune:** *token bucket* su Redis, con due campi per cliente (\`tokens\` e \`ts\`) e uno script Lua che riceve capacità e ricarica al secondo.`,
    { openai: 'Confrontare gli algoritmi e decidere carico, limiti per cliente e guasti', anthropic: 'Scrivere lo script Lua che conta le richieste' },
  ),
  agree: `La scelta comune rispetta il vincolo sui bordi e le due parti si incastrano: lo script riceve capacità e ricarica, io definisco da dove arrivano.

VERDETTO: CONCORDO`,
  part: {
    openai: `**Algoritmo.** Finestra fissa: fino al doppio del limite ai bordi. Registro scorrevole: preciso, ma la memoria cresce con il traffico. *Token bucket*: preciso e con memoria costante.

**Limiti per cliente.** Tabella di configurazione, con una copia in memoria aggiornata ogni 30 secondi.

**Carico.** Uno script per richiesta, quindi 20.000 operazioni al secondo: da misurare su un nodo, poi Redis Cluster.

**Guasto di Redis.** Tempo massimo di 20 ms, poi un limite locale su ogni server.`,
    anthropic: `Ricarica, controllo e consumo stanno in un solo script, quindi l’operazione è atomica. L’ora è quella di Redis.

${LUA}

**Meno sicuro di:** la raffica iniziale, pari alla capacità, potrebbe non essere gradita.`,
  },
  check: `Il tuo script mi torna: è atomico e non dipende dall’orologio dei server.

Ti manca solo una cosa: di’ che cosa fare con il secondo valore restituito. È l’attesa da mettere in \`Retry-After\`.`,
  analysis: { openai: FIXED_WINDOW, anthropic: SLIDING_LOG },
  critique: {
    openai: `Il tuo registro scorrevole salva una voce per richiesta. Un cliente con limite di 100.000 richieste al minuto occupa da solo diversi megabyte, e ogni pulizia del set costa di più proprio quando il traffico sale.

Hai ragione sull’atomicità: nella mia proposta, se il processo cade tra \`INCR\` ed \`EXPIRE\`, la chiave non scade mai e il cliente resta bloccato.

Quindi abbandono la finestra fissa. Il *token bucket* dà la stessa precisione ai bordi con due soli campi per cliente.`,
    anthropic: `La tua finestra fissa viola il requisito. Con un limite di 100 al minuto, un cliente può inviare 100 richieste alle 12:00:59 e altre 100 alle 12:01:00: 200 in due secondi.

Nessuno dei due ha detto cosa succede se Redis non risponde.

Una cosa l’hai fatta meglio di me: il tuo costo per richiesta è costante, mentre il mio registro cresce con il traffico.

Io tengo lo script Lua e sostituisco il registro con un *token bucket*. Uso l’orologio di Redis, perché quelli dei server applicativi possono divergere.`,
  },
  criteria: `1. **Bordi delle finestre:** in nessun intervallo un cliente deve superare capacità più ricarica.
2. **Atomicità:** due richieste simultanee su server diversi non devono usare lo stesso gettone.
3. **Orologi:** il risultato non deve dipendere dall’ora dei singoli server.
4. **Memoria:** costo costante per cliente, anche con limiti alti.
5. **Guasto di Redis:** il comportamento va deciso, non lasciato al caso.`,
  review: [
    `1. **Bordi (critico).** Se il limite si azzera a orario fisso, 100 richieste alle 12:00:59 e 100 alle 12:01:00 passano tutte: il doppio del consentito. *Correzione:* token bucket.
2. **Atomicità.** Lettura e scrittura separate permettono a due server di usare lo stesso gettone. *Correzione:* un solo script Lua.
3. **Guasto di Redis.** Non è previsto. Senza un tempo massimo, ogni richiesta all’API resta in attesa.

VERDETTO: NON CONCORDO`,
    `I tre problemi sono risolti: il token bucket non ha bordi, lo script è atomico e usa l’orologio di Redis, e il caso di guasto ora è una scelta esplicita.

Resta un solo punto da tenere d’occhio, che non cambia la soluzione: un cliente con traffico enorme concentra il carico su un singolo nodo.

VERDETTO: CONCORDO`,
  ],
  revision: `Tutte e tre le obiezioni sono fondate. Versione aggiornata:

- **Algoritmo:** token bucket, con due campi per cliente (\`tokens\` e \`ts\`).
- **Atomicità:** ricarica, controllo e consumo in un unico script Lua, con l’orologio di Redis.
- **Guasto:** tempo massimo di 20 ms, poi limite locale di riserva su ogni server.
- **Limiti per cliente:** capacità e ricarica passate come argomenti dello script.`,
  synthesis: `Usa un **token bucket su Redis, eseguito da uno script Lua**. Ogni cliente ha un secchiello che si ricarica di continuo, quindi non esistono finestre che si azzerano né bordi da sfruttare.

## Perché questa scelta

| Algoritmo | Preciso ai bordi | Memoria per cliente | Adatto qui |
|---|---|---|---|
| Finestra fissa | No, fino al doppio del limite | Costante | No |
| Registro scorrevole | Sì | Cresce con il traffico | Solo con limiti bassi |
| **Token bucket** | **Sì** | **Costante, due campi** | **Sì** |

## Lo script

Ricarica, controllo e consumo avvengono in un’unica operazione atomica. L’ora è quella di Redis, così non contano le differenze tra i server.

${LUA}

## Come integrarlo

1. **Limiti per cliente.** Tieni capacità e ricarica in una tabella, con una copia in memoria aggiornata ogni 30 secondi.
2. **Risposta oltre il limite.** Restituisci \`429\` con l’intestazione \`Retry-After\`, usando il secondo valore dello script.
3. **Carico.** Uno script per richiesta significa 20.000 operazioni al secondo. Misuralo su un nodo; se serve più margine, usa Redis Cluster, che distribuisce i clienti in base alla chiave.
4. **Guasto di Redis.** Imposta un tempo massimo di 20 ms, poi passa a un limite locale su ogni server, pari al limite del cliente diviso per il numero di server.

## Limiti da conoscere

- Il secchiello pieno consente una raffica iniziale pari alla capacità. Se non la vuoi, riduci la capacità e lascia invariata la ricarica.
- Un singolo cliente molto grande resta su un solo nodo. Se succede, dividi il suo secchiello in più parti.`,
};

function generic(question: string): Script {
  const q = question.replace(/\s+/g, ' ').trim();
  const short = q.length > 120 ? `${q.slice(0, 120)}…` : q;
  return {
    split: divided(
      `*Testo simulato.* Con una chiave API reale, qui un modello leggerebbe la tua domanda e proporrebbe un piano:

> ${short}`,
      { openai: 'La prima metà del lavoro', anthropic: 'La seconda metà del lavoro' },
      false,
    ),
    agree: `*Testo simulato.* L’altro modello approva il piano oppure chiede di cambiarlo.

VERDETTO: CONCORDO`,
    part: `*Testo simulato.* Qui un modello svolge la sua parte. L’altro la controlla e aggiunge la propria nella risposta.`,
    check: `*Testo simulato.* Qui un modello controlla la parte dell’altro e segnala errori e lacune.`,
    analysis: `*Testo simulato.* Con una chiave API reale, qui il modello analizzerebbe da solo la tua domanda:

> ${short}

1. **Interpretazione:** cosa chiedi e quali vincoli contano.
2. **Soluzione:** passaggi, calcoli o codice completi.
3. **Dubbi:** i punti da verificare nel confronto.`,
    critique: `*Testo simulato.* In questa fase il modello legge la proposta dell’altro e segnala:

- **errori**, con la prova o un controesempio;
- **lacune**, cioè cosa manca e perché conta;
- **punti migliori** dell’altra proposta, da riprendere;
- **correzioni** alla propria.`,
    criteria: `*Testo simulato.* Prima di vedere la soluzione, il modello prepara i criteri per giudicarla: requisiti impliciti, errori probabili e casi limite.`,
    review: [
      `*Testo simulato.* Il modello ha trovato un’ipotesi non dichiarata e un caso limite non gestito, e chiede una correzione.

VERDETTO: NON CONCORDO`,
      `*Testo simulato.* Le correzioni risolvono i problemi segnalati.

VERDETTO: CONCORDO`,
    ],
    revision: `*Testo simulato.* L’autore valuta ogni obiezione, corregge quelle fondate e spiega perché respinge le altre.`,
    synthesis: `**Questa è una risposta dimostrativa:** nessun modello ha elaborato la tua domanda. Il percorso che hai visto è però quello reale.

| Fase | Cosa succede con i modelli veri |
|---|---|
| 1. Inizio | Decidono insieme il piano, oppure preparano due proposte separate |
| 2. Lavoro | Ognuno fa la sua parte, oppure si criticano a vicenda |
| 3. Risposta | Uno dei due scrive la risposta definitiva |

Per avere risposte vere apri le **Impostazioni**, collega le chiavi API di OpenAI e Anthropic e disattiva la modalità demo.

Per vedere una discussione completa, con tabelle e codice, prova invece la domanda di esempio che trovi in una nuova sessione.`,
  };
}

function scriptText(req: CallRequest): string {
  const script = req.question.trim() === DEMO_QUESTION ? RATE_LIMITER : generic(req.question);
  if (req.role === 'review') return script.review[Math.min(req.round ?? 1, 2) - 1];
  // In demo il modello leggero non prova: si vede il percorso completo.
  if (req.role === 'quick') return '<passa/>';
  const value = script[req.role];
  return typeof value === 'string' ? value : value[req.provider];
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

const THINK_MS = { none: 300, low: 900, medium: 1600, high: 2400, xhigh: 3200, max: 4000 };

export const demoCaller: Caller = async (req) => {
  // Uno dei due è un po' più lento, come succede davvero.
  await sleep(THINK_MS[req.effort] * (req.provider === 'openai' ? 1 : 1.3), req.signal);
  const text = scriptText(req);
  for (const chunk of text.match(/[\s\S]{1,14}/g) ?? []) {
    req.onText(chunk);
    await sleep(22, req.signal);
  }
  const tokens = (s: string) => Math.ceil(s.length / 4);
  return {
    text,
    truncated: false,
    usage: {
      input: tokens(req.system + req.question + req.instruction),
      cacheRead: 0,
      cacheWrite: 0,
      output: tokens(text),
    },
  };
};
