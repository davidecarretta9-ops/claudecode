# Council

Fai una domanda difficile, ChatGPT e Claude ne discutono tra loro e ricevi una risposta sola.

## Avvio in locale

Serve [Node.js](https://nodejs.org) 22.13 o successivo.

```bash
cd council
npm install
npm run dev
```

Apri <http://localhost:3000>, crea un account e scegli:

- **modalità demo**, per vedere il flusso senza chiavi e senza costi;
- **le tue chiavi API**, per risposte vere.

Per l'uso quotidiano è più veloce la versione ottimizzata: `npm run build`, poi `npm start`.

L'avviso `SQLite is an experimental feature` che compare nel terminale è innocuo.

## Inserire le chiavi

1. **OpenAI:** crea una chiave su <https://platform.openai.com/api-keys>. Inizia con `sk-`.
2. **Anthropic:** crea una chiave su <https://platform.claude.com/settings/keys>. Inizia con `sk-ant-`.
3. Incollale nella schermata iniziale, oppure in **Impostazioni**, e premi **Verifica e collega**.
4. Se eri in modalità demo, disattivala dalle impostazioni.

ChatGPT Plus e Claude Pro **non** includono le API: serve un credito separato su entrambi i siti. Conviene impostare un limite di spesa mensile per ciascuno.

## Accesso con Google e GitHub

Facoltativo: email e password funzionano comunque. Puoi configurarne anche uno solo.

Nella cartella `council` crea il file delle impostazioni, se non c'è già:

```bash
cp -n .env.example .env.local
```

**GitHub**

1. Apri <https://github.com/settings/developers> → **OAuth Apps** → **New OAuth App**.
2. Compila:
   - *Homepage URL*: `http://localhost:3000`
   - *Authorization callback URL*: `http://localhost:3000/api/auth/oauth/github/callback`
3. Registra l'app, copia il **Client ID** e genera un **client secret**.

**Google**

1. Apri <https://console.cloud.google.com/auth/clients> e crea un progetto, se non ne hai uno.
2. Se richiesto, completa la configurazione iniziale: nome dell'app, la tua email e pubblico **Esterno**.
3. Crea un client di tipo **Applicazione web**.
4. Tra gli **URI di reindirizzamento autorizzati** aggiungi `http://localhost:3000/api/auth/oauth/google/callback`.
5. Copia **ID client** e **client secret**.

Scrivi i valori in `.env.local`, togliendo il `#` a inizio riga, poi riavvia l'app:

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

- Gli indirizzi devono coincidere esattamente. Usa `localhost`, non `127.0.0.1`, e la porta 3000.
- Council chiede solo l'email e non conserva i permessi ricevuti.
- Se hai già un account con password e la stessa email, entra con la password e collega Google o GitHub da **Impostazioni**. Non succede in automatico, perché Council non verifica le email di chi si registra con la password.

## Bot

Un bot è un assistente che lavora in background e ti scrive per primo. Premi **+** accanto a **Bot** nella barra laterale, dagli un nome e spiega cosa deve fare.

- **Controlla da solo** agli orari che scegli, cerca sul web e ti scrive. Se non c'è nulla di utile resta in silenzio: nella chat vedi solo una riga con i controlli fatti.
- **Promemoria:** scrivigli “ricordami venerdì alle 9 di chiamare Anna”.
- **Appunti:** si segna ciò che serve ricordare. Li leggi e li correggi da **Modifica bot**.
- **Notifiche:** arrivano dal browser se Council è aperto in un'altra scheda o finestra.
- **Chiave:** ne basta una, quella del modello che lo guida.

Da sapere:

- Lavora solo mentre il server di Council è acceso. Al riavvio recupera l'ultimo controllo saltato e i promemoria scaduti.
- Non può leggere email o calendario, né fare acquisti: cerca sul web e scrive messaggi.
- Ogni controllo usa il tuo credito API. Ogni bot ha un limite di spesa mensile, 5 $ se non lo cambi. È calcolato sui prezzi di listino e non conta i lavori interrotti o falliti, quindi imposta un limite anche sui siti di OpenAI e Anthropic.
- Se la chiave o il credito non funzionano, il bot si mette in pausa e te lo dice.

## Come funziona

```
Browser ──► server Next.js ──► OpenAI (Responses API)
        ◄── (streaming)    ──► Anthropic (Messages API)
                  │
                  └── data/council.db (SQLite)
```

Il browser non chiama mai i provider: lo fa il server. Così non ci sono problemi di CORS e le chiavi non finiscono nella pagina.

| Fase | Dibattito e sintesi | Avvocato del diavolo |
|---|---|---|
| 1. Analisi | Entrambi scrivono una proposta, in parallelo | Uno propone, l'altro prepara i criteri di verifica senza vedere la proposta |
| 2. Confronto | Ognuno critica la proposta dell'altro | Critica e correzione, finché il critico concorda (massimo 3 giri) |
| 3. Sintesi | Uno scrive la risposta finale | Chi ha proposto scrive la risposta finale |
| Chiamate | 5 | da 4 a 8 |

La discussione gira sul server: se chiudi la pagina continua, e quando torni la ritrovi.

**Se qualcosa va storto**

- Un modello non risponde (timeout, troppe richieste, guasto): si prosegue con l'altro e un avviso lo dichiara.
- Problema che puoi risolvere solo tu (chiave, credito, modello non disponibile): la discussione si ferma subito, per non spendere altri token.

### Cartelle

```
src/
  app/           pagine e API (api/…)
  components/    interfaccia
  lib/           codice condiviso tra browser e server
    catalog.ts     modelli, prezzi, livelli di sforzo
    task.ts        scelta automatica di chi scrive la risposta
    turn.ts        stato di una discussione
    bots.ts        orari, limiti e formato delle risposte dei bot
  instrumentation.ts   avvia la sveglia dei bot insieme al server
  server/        solo server
    council.ts     regia della discussione
    prompts.ts     istruzioni date ai modelli
    providers.ts   chiamate a OpenAI e Anthropic
    demo.ts        discussione simulata
    runs.ts        discussioni in corso
    bots.ts        lavoro dei bot e sveglia
    bot-prompts.ts, bot-providers.ts, bot-demo.ts
    oauth.ts       accesso con Google e GitHub
    db.ts, crypto.ts, keys.ts, http.ts
tests/
```

### Modifiche frequenti

- **Modelli o prezzi nuovi:** `src/lib/catalog.ts`.
- **Come ragionano e discutono:** `src/server/prompts.ts`.
- **Istruzioni dei bot:** `src/server/bot-prompts.ts`. I modelli pronti sono in `src/components/BotDialog.tsx`.
- **Regola della scelta automatica:** `src/lib/task.ts`.
- **Colori, vetro e animazioni:** `src/app/globals.css`. Lo sfondo è in `src/components/Lights.tsx`.

I livelli Basso, Medio e Alto diventano `reasoning.effort` per OpenAI e `output_config.effort` per Anthropic. I modelli Claude attuali non accettano più un numero fisso di token di ragionamento.

## Sicurezza e dati

- Le password sono salvate come hash (scrypt), le chiavi API cifrate (AES-256-GCM).
- La chiave di cifratura è in `data/secret.key`, oppure in `COUNCIL_SECRET`. Se la perdi, basta reinserire le chiavi API.
- La cartella `data/` contiene tutto: fanne una copia e non pubblicarla. È già esclusa da Git.
- A OpenAI si chiede di non conservare le conversazioni (`store: false`). Claude Opus 5.6 e Fable 5.2 richiedono che Anthropic conservi i dati per 30 giorni.
- Se i filtri di sicurezza di un modello Claude bloccano una domanda, Anthropic può far rispondere un altro suo modello. In quel caso la tavola rotonda mostra il nome di quello che ha risposto.

## Pubblicarla online

- Serve un server sempre acceso con disco permanente e **un solo processo**: un VPS, oppure un contenitore con un volume. Le piattaforme serverless come Vercel non vanno bene senza sostituire SQLite e `runs.ts`.
- Usa HTTPS e imposta `COUNCIL_SECRET` (vedi `.env.example`).
- Per l'accesso con Google e GitHub imposta `COUNCIL_URL` e registra gli indirizzi di ritorno del sito pubblico. Per GitHub conviene creare una seconda app, separata da quella di prova.
- Chiunque raggiunga l'indirizzo può creare un account. Ognuno usa solo le proprie chiavi, ma se l'app è solo per te mettila dietro una VPN o una password del proxy.

## Limiti noti

- Non c'è il recupero della password.
- I costi sono stime. Non considerano i prezzi maggiorati che alcuni modelli applicano ai testi molto lunghi.
- Non si possono allegare file.

## Controlli

```bash
npm test            # motore, bot, provider, accessi, errori, cifratura
npm run typecheck
```

I test non usano chiavi reali e non spendono credito.
