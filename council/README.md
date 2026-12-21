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
  server/        solo server
    council.ts     regia della discussione
    prompts.ts     istruzioni date ai modelli
    providers.ts   chiamate a OpenAI e Anthropic
    demo.ts        discussione simulata
    runs.ts        discussioni in corso
    db.ts, crypto.ts, keys.ts, http.ts
tests/
```

### Modifiche frequenti

- **Modelli o prezzi nuovi:** `src/lib/catalog.ts`.
- **Come ragionano e discutono:** `src/server/prompts.ts`.
- **Regola della scelta automatica:** `src/lib/task.ts`.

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
- Chiunque raggiunga l'indirizzo può creare un account. Ognuno usa solo le proprie chiavi, ma se l'app è solo per te mettila dietro una VPN o una password del proxy.

## Limiti noti

- Non c'è il recupero della password.
- I costi sono stime. Non considerano i prezzi maggiorati che alcuni modelli applicano ai testi molto lunghi.
- Non si possono allegare file.

## Controlli

```bash
npm test            # motore, provider, errori, cifratura
npm run typecheck
```

I test non usano chiavi reali e non spendono credito.
