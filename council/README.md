# Council

Puoi rivolgere la domanda a un solo modello oppure far collaborare ChatGPT e Claude. I bot lavorano anche in background. La modalità Code usa Claude Agent e Codex sui file del computer o su un progetto GitHub.

**Per cominciare con consumi contenuti**, apri **Configura la sessione**, scegli **Risposta diretta**, seleziona il modello e imposta lo sforzo su **Medio** e la cronologia su **Bilanciata**. Se vedi **Demo**, disattivala nelle impostazioni per ottenere risposte reali. Con le API le richieste sono a pagamento.

### Aggiornare un’installazione esistente

1. Ferma il server. Fai una copia della cartella dei dati (di norma `data/`, oppure quella di `COUNCIL_DATA_DIR`) e del file `.env.local`. Conserva anche la chiave di cifratura `data/secret.key` o il valore di `COUNCIL_SECRET`.
2. Estrai la nuova versione in una cartella separata. Ripristina la configurazione e riutilizza la stessa cartella dati. Per i percorsi relativi copia i dati nella posizione corrispondente. Mantieni attiva una sola istanza per database.
3. Dalla nuova cartella `council` esegui `npm ci`, poi `npm run build` e infine `npm start`. Verifica che le chat precedenti siano presenti prima di rimuovere la vecchia installazione.
4. Se l’abbonamento scelto è diventato indisponibile, Council sospende l’uso delle chiavi salvate. In **Impostazioni** puoi confermare esplicitamente le API a consumo. Anche alcuni account precedenti senza preferenza registrata richiedono conferma.

## Avvio in locale

Serve [Node.js](https://nodejs.org) 22.13 o successivo.

```bash
cd council
npm install
npm run dev
```

Apri <http://localhost:3000> e crea un account. Collega l’abbonamento o la chiave API di almeno un modello. Puoi anche scegliere la **modalità demo** per vedere risposte simulate.

Per l'uso quotidiano è più veloce la versione ottimizzata: `npm run build`, poi `npm start`.

`npm install` scarica circa 800 MB: sono i programmi di Claude Agent e Codex. Servono per gli abbonamenti e per la modalità Code. Se usi solo le chiavi API in Chat e con i bot, basta `npm install --omit=optional`.

L'avviso `SQLite is an experimental feature` che compare nel terminale è innocuo.

## Usare i tuoi abbonamenti

Chat, bot e Code usano i tuoi abbonamenti ChatGPT e Claude, senza chiavi API. L'accesso si fa una volta sola, nel terminale, dalla cartella `council`:

```bash
npx @anthropic-ai/claude-code auth login   # Claude
npx codex login                            # ChatGPT
```

Si apre il browser: entra con il tuo account. Poi torna in Council: la schermata iniziale e **Impostazioni** mostrano se è tutto collegato. Se usi già Claude Code o Codex su questo computer, probabilmente lo è già.

Come funziona: Council avvia sul tuo computer i programmi ufficiali Claude Code e Codex, con l'accesso che hai fatto tu. Non vede le password e non salva i tuoi accessi. In Chat e con i bot i programmi non possono toccare i tuoi file.

Da sapere:

- **Limiti.** Valgono quelli dei tuoi abbonamenti. Una risposta diretta richiede un solo intervento. Il dibattito di norma ne richiede cinque. I programmi ufficiali possono eseguire più operazioni interne per ogni intervento. Se hai attivato l’uso extra a pagamento sul sito del fornitore, il superamento della quota può comportare costi.
- **ChatGPT** consegna ogni risposta tutta insieme, non parola per parola.
- **Audio e video:** la voce non si può trascrivere, serve la chiave API di OpenAI. Di un video restano i fotogrammi.
- **PDF:** Claude vede il documento intero, ChatGPT solo il testo.
- **Chi può usarli:** solo il proprietario di Council, cioè il primo account creato (si cambia con `COUNCIL_OWNER`). Gli abbonamenti sono personali: gli altri account usano le proprie chiavi API.
- **Regole:** Anthropic vieta alle app di gestire l'accesso Claude dei propri utenti, e permette di entrare con il proprio abbonamento nel suo programma ufficiale. Council usa questa seconda strada, solo per te. Le regole però non parlano di un caso come questo e possono cambiare: controllale su <https://code.claude.com/docs/en/legal-and-compliance>.
- **Privacy:** valgono le impostazioni dei tuoi account ChatGPT e Claude, anche sull'uso delle conversazioni per migliorare i modelli.

## In alternativa, le chiavi API

Da **Impostazioni → Come usare ChatGPT e Claude** scegli **Chiavi API**. Si paga a consumo.

1. **OpenAI:** crea una chiave su <https://platform.openai.com/api-keys>. Inizia con `sk-`.
2. **Anthropic:** crea una chiave su <https://platform.claude.com/settings/keys>. Inizia con `sk-ant-`.
3. Incollale lì e premi **Verifica e collega**.
4. Se eri in modalità demo, disattivala dalle impostazioni.

ChatGPT Plus e Claude Pro **non** includono le API: serve credito sul sito di ogni fornitore che usi tramite API. Conviene impostare un limite di spesa mensile per ciascuno.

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

## Allegati

Con **+** accanto al campo di testo alleghi immagini, audio, video e file. Puoi anche trascinarli nella pagina o incollarli. Funziona in Chat, con i bot e in Code: ChatGPT e Claude ricevono sempre lo stesso materiale.

| Cosa | Cosa ricevono i modelli | Limite |
|---|---|---|
| Immagini | l'immagine, rimpicciolita se è molto grande | 20 MB |
| PDF | il documento intero, figure comprese (con gli abbonamenti ChatGPT legge solo il testo) | 20 MB |
| Word, Excel, PowerPoint, LibreOffice | solo il testo, senza figure e grafici | 20 MB |
| Testo, CSV, codice | il testo | 20 MB |
| Audio | la trascrizione | 60 minuti, 500 MB |
| Video | da 4 a 20 fotogrammi e la trascrizione della voce | 60 minuti, 500 MB |

- Al massimo 10 allegati per messaggio. Se un testo supera i 300.000 caratteri, i modelli leggono solo la prima parte.
- Un clic su un allegato già inviato mostra ciò che i modelli hanno ricevuto.
- **Per la voce di audio e video serve una chiave API di OpenAI**, che fa la trascrizione. Con gli abbonamenti non è disponibile. Costa circa 0,27 $ per un'ora (0,0045 $ al minuto). Senza, di un video restano solo i fotogrammi. I suoni e la musica non vengono descritti.
- La registrazione completa non viene salvata: il browser ne ricava voce e fotogrammi e invia solo quelli. Se il browser non sa aprire un formato, te lo dice: MP3 e MP4 vanno quasi sempre bene.
- In Chat, **Bilanciata** include automaticamente i file dell’ultimo scambio precedente, **Estesa** quelli degli ultimi due. All’interno della stessa chat puoi richiamare un file precedente indicando il nome completo, ad esempio `dati.csv`. A parità di nome viene richiamata la versione più recente. Restano validi i limiti complessivi degli allegati. I bot riprendono gli allegati dei messaggi più recenti solo nelle risposte alle tue domande.
- In Code gli agenti ricevono una copia dei file in una cartella temporanea e possono metterli nel progetto. Dei video ricevono solo fotogrammi e trascrizione.
- Gli allegati stanno in `data/files` e si eliminano insieme alla conversazione. Ogni account ha 5 GB.

## Bot

Un bot è un assistente che lavora in background e ti scrive per primo. Premi **+** accanto a **Bot** nella barra laterale, dagli un nome e spiega cosa deve fare.

- **Controlla da solo** agli orari che scegli, cerca sul web e ti scrive. Se non c'è nulla di utile resta in silenzio: nella chat vedi solo una riga con i controlli fatti.
- **Promemoria:** scrivigli “ricordami venerdì alle 9 di chiamare Anna”.
- **Appunti:** si segna ciò che serve ricordare. Li leggi e li correggi da **Modifica bot**.
- **Notifiche:** arrivano dal browser se Council è aperto in un'altra scheda o finestra.
- **Chi lo guida:** **Insieme**, **ChatGPT** o **Claude**. Si cambia quando vuoi da **Modifica bot**. A un bot con un modello solo basta un accesso.

**Insieme** funziona così:

1. **Claude pensa:** quando gli scrivi, decide come procedere.
2. **ChatGPT fa:** cerca, lavora e ti risponde.

Sotto il messaggio puoi aprire i due passaggi. Controlli automatici, promemoria e saluti li fa solo ChatGPT, perché non c'è nulla da decidere: così Claude non consuma. Se ChatGPT ha un problema temporaneo risponde Claude, e te lo dice. Se invece mancano accesso o credito, il bot si ferma.

Da **Personalizza**, nella finestra del bot, scegli occhi, colore e ambiente della sua chat.

Da sapere:

- Lavora solo mentre il server di Council è acceso. Al riavvio recupera l'ultimo controllo saltato e i promemoria scaduti.
- Non può leggere email o calendario, né fare acquisti: cerca sul web, legge ciò che gli alleghi e scrive messaggi.
- Ogni controllo consuma un po' del limite dei tuoi abbonamenti: con più bot, meglio pochi controlli al giorno.
- Con le chiavi API ogni controllo usa il tuo credito. Ogni bot ha un limite di spesa mensile, 5 $ se non lo cambi. È calcolato sui prezzi di listino e non conta gli interventi interrotti o falliti, quindi imposta un limite anche sui siti di OpenAI e Anthropic.
- Se l'accesso, la chiave o il credito non funzionano, il bot si mette in pausa e te lo dice.

## Code

In alto nella barra laterale scegli **Chat** o **Code**. In Code gli agenti lavorano su una cartella del tuo computer o [nel cloud](#nel-cloud), su un repository GitHub: leggono i file, li modificano e provano il risultato.

1. Scegli chi lavora: **Insieme**, **Solo Claude Agent** (lo stesso motore di Claude Code) o **Solo Codex** (l'agente di OpenAI).
2. Scegli dove si lavora: **Sul computer**, e indica la cartella, oppure **Nel cloud**.
3. Scegli cosa può fare e scrivi la richiesta.

| | Claude Agent | Codex |
|---|---|---|
| Solo lettura | legge e basta | legge, può eseguire comandi che non modificano nulla |
| Chiede prima | chiede prima di ogni modifica o comando | non disponibile |
| Modifica da solo | modifica i file della cartella ed esegue comandi isolati, chiede per il resto | uguale, ma ciò che non è permesso gli è vietato |
| **Fa tutto da solo** | non chiede mai: ogni comando è già approvato, anche con internet e fuori dalla cartella | non chiede mai: usa anche internet e Git, ma scrive solo nella cartella |

**Fa tutto da solo** si sceglie all'inizio, oppure dopo: premi il nome in alto, o **Consenti tutto e non chiedere più** quando arriva una richiesta. Attenzione: con questo permesso nessuno ti avvisa prima di un comando sbagliato, e Claude Agent può toccare anche file fuori dalla cartella. Usalo su progetti di cui ti fidi, salvati con Git. Nel cloud non serve: lì non chiedono mai.

**Le tue parole arrivano intatte.** Council non riscrive la richiesta e non dà istruzioni sue a Claude Code e Codex: con **Solo Claude Agent** o **Solo Codex** è come usarli direttamente. Se sono in due, passa a Codex anche il piano di Claude (vedi [Cosa aggiunge Council](#cosa-aggiunge-council)). Con **Fa tutto da solo** e **Solo lettura** Claude usa anche le tue preferenze e le tue guide personali, se ne hai in `~/.claude`. Con gli altri permessi no, perché un comando che hai già approvato altrove salterebbe la domanda.

**Insieme** funziona così:

1. **Claude pensa.** Guarda il progetto quanto serve, con lo sforzo che hai scelto, e dice come procedere. Riceve solo gli strumenti per leggere e cercare nei file: gli altri si pagherebbero a ogni passaggio senza servire.
2. **Codex fa.** Riceve le tue parole così come sono, più il piano di Claude. Legge, modifica, prova e ti risponde.

Succede alla prima richiesta di una sessione. Dopo continua Codex da solo, perché conosce già il lavoro. Per richiamare Claude premi **Solo Codex** sotto il campo di testo: diventa **Prima decide Claude** e vale per quella richiesta.

- **Costi:** 2 interventi la prima volta, poi uno. Claude legge il progetto per fare il piano, quindi consuma anche lui: per spendere meno scegli per lui uno sforzo più basso, oppure **Solo Codex**.
- **Nulla si fa due volte:** nessuno ricontrolla il lavoro. Per questo conviene dare un'occhiata alle modifiche prima di usarle.
- **Resoconto:** è la risposta di Codex, lunga quanto decide lui. Nella **Tavola rotonda** trovi il piano di Claude e, sotto ogni messaggio, letture, modifiche e comandi.
- **Chiede prima:** Codex non sa chiedere permessi mentre lavora, quindi te ne chiede uno solo, per tutto il lavoro. Se rifiuti, lavora Claude Agent.
- **Se Codex si ferma**, ad esempio perché il credito è finito, continua Claude Agent. Se si ferma Claude, Codex lavora da solo. Un avviso te lo dice.

Da sapere:

- **Per spendere meno** apri una nuova sessione quando cambi argomento: in una sessione lunga gli agenti si portano dietro ciò che è successo prima. Oltre una certa lunghezza lo riassumono da soli.
- **Usa Git nella cartella**, oppure fanne una copia: senza, le modifiche non si possono annullare. Con Git, il pulsante in alto a destra mostra tutto ciò che è cambiato.
- **Consumi:** un lavoro lungo fa molti passaggi e consuma il limite degli abbonamenti più di una domanda. Con le chiavi API si paga a consumo, e in Council non c'è un limite di spesa: impostalo sui siti di OpenAI e Anthropic.
- **Chi può usarla:** solo il primo account creato e solo da `http://localhost`. Si cambia con `COUNCIL_OWNER` e `COUNCIL_CODE` (vedi `.env.example`).
- **Protezioni** (tranne Claude Agent con **Fa tutto da solo**): i comandi non possono scrivere fuori dalla cartella (tranne nelle cartelle temporanee) e non vedono le chiavi API, i tuoi accessi a Claude e ChatGPT, i dati di Council e le cartelle più comuni con password (`.ssh`, `.aws`…). Possono però leggere altri file del computer. È una protezione in più, non una garanzia: non usarla su progetti di cui non ti fidi.
- **Su Linux** Claude Agent può isolare i comandi solo se installi `bubblewrap` e `socat`. Senza, chiede il permesso per ognuno, tranne con **Fa tutto da solo**. Su macOS non serve nulla.
- Legge `CLAUDE.md` (Claude) e `AGENTS.md` (Codex) della cartella. Non usa le tue impostazioni personali di Claude Code o Codex, né le loro estensioni.
- Fino a 3 lavori insieme, mai due nella stessa cartella. Se chiudi la pagina continuano; se spegni il server si fermano.
- In modalità demo il lavoro è simulato e non tocca i file.

### Nel cloud

Claude e Codex lavorano nei loro ambienti online su un repository GitHub. Usano sempre i tuoi **abbonamenti** Claude e ChatGPT. Si collega tutto una volta sola, da **Impostazioni → Code nel cloud**:

1. **GitHub:** crea un token dal link già pronto, scegli i repository e incollalo.
2. **Claude:** su <https://claude.ai/code/routines> crea un'attività con le istruzioni che copi da Council, i tuoi repository e il trigger **API**. Poi incolla in Council l'indirizzo e il token.
3. **ChatGPT:** su <https://chatgpt.com/codex> collega GitHub e prepara un ambiente per il progetto. Poi, nella cartella `council`, esegui `npx codex login` e accedi con ChatGPT.

Bastano GitHub e uno dei due. Per farli lavorare insieme servono entrambi.

Scegli **Nel cloud**, il repository e il ramo da cui partire, poi scrivi la richiesta. Il risultato arriva in un ramo nuovo, `council/…`: il ramo di partenza non cambia. Guarda le modifiche, premi **Apri richiesta di modifica** e accettala su GitHub.

Da sapere:

- Insieme funziona come sul computer: Claude dice come procedere, Codex fa il lavoro. Prima di eliminare un ramo temporaneo, Council verifica il nome generato e il commit. Se la consegna fallisce o il ramo cambia, controlla il riferimento indicato nell’avviso su GitHub.
- **Il computer deve restare acceso** con Council avviato: il lavoro è nel cloud, ma è Council che passa le indicazioni dall'uno all'altro.
- **Limiti:** valgono quelli dei tuoi abbonamenti. Claude accetta 30 avvii all'ora per ogni attività, e un lavoro insieme ne usa uno.
- **Modello e sforzo** si scelgono sui loro siti: per Claude nell'attività, per Codex su chatgpt.com/codex.
- **Interrompi** ferma Council. Claude però può continuare nel cloud: per fermarlo apri la sua sessione dal link **Apri**.
- Codex deve riuscire a pubblicare il lavoro su GitHub. Se non ci riesce e lavorano insieme, il lavoro lo fa Claude.
- Gli allegati non sono disponibili: metti i file nel repository.
- Gli avvii dal di fuori delle attività di Claude sono ancora in anteprima: Anthropic può cambiarli.

## Aspetto

Premi la tavolozza in basso nella barra laterale. Ogni scelta si vede e si salva subito, per il tuo account.

- **Ambiente:** lo sfondo e la tinta del vetro. Scegline uno pronto o ricavalo da un tuo colore. Code può averne uno diverso da Chat, e ogni bot il suo.
- **Colori di ChatGPT e Claude:** pronti o a piacere. Se un colore è troppo scuro o troppo chiaro, Council lo corregge quanto basta perché si legga.
- **Luci dello sfondo:** più tenui, più intense o ferme.

**Ripristina** riporta tutto com'era all'inizio.

## Token usati

In basso nella barra laterale vedi i **token di oggi**: quelli di ChatGPT, quelli di Claude e il totale. Il numero sale mentre lavorano.

- Sotto ogni conversazione, bot o sessione di Code c'è il conto di quella soltanto.
- Premi uno dei due per il dettaglio: oggi, 7 o 30 giorni, divisi tra Chat, Bot e Code.
- **Claude** si aggiorna mentre scrive: per qualche secondo è una stima, poi arriva il numero vero.
- **ChatGPT** si aggiorna a ogni passaggio in Code, e alla fine di ogni risposta in Chat e con i bot: prima non comunica quanti token ha usato.
- Se interrompi un lavoro, resta contato ciò che Council ha visto fino a quel momento.
- Non sono compresi Code nel cloud, le risposte demo, ciò che usi fuori da Council e quello che hai fatto prima di questa funzione.

### Quanto resta degli abbonamenti

Con gli abbonamenti, lo stesso riquadro mostra quanto hai già **usato dei limiti** di ChatGPT e Claude: quello di qualche ora e quello della settimana. Nel dettaglio trovi anche quando si azzerano e quanto è salito per il lavoro di Council.

- La percentuale arriva dai programmi ufficiali e comprende tutto l'account, anche ciò che fai fuori da Council. Leggerla non consuma nulla.
- Si aggiorna quando un lavoro inizia, ogni 45 secondi mentre va avanti e pochi secondi dopo la fine. A riposo, ogni 5 minuti.
- La parte di Council è una stima: è quanto è salita la percentuale mentre lavorava. Un lavoro breve può non spostarla, perché ChatGPT comunica solo numeri interi. Il lavoro nel cloud non è attribuito a Council.

**Dove vanno, passaggio per passaggio:** quando lavorano in due, sotto ogni messaggio della **Tavola rotonda** vedi quanti token sono entrati e usciti, e salgono mentre lavorano. In fondo, **Dove vanno i token** separa ciò che serve a decidere, a fare il lavoro e a unire il risultato, e dice quanto pesa ciò che si sono scritti (è una stima: quattro caratteri per token). Con i bot si vede a risposta finita; nel cloud non si conosce.

Per nascondere token e percentuali: **Impostazioni → Mostra tempo e token**. Il conteggio continua comunque.

### Consumare meno

- **Risposta diretta** invia la richiesta a ChatGPT oppure a Claude. Basta un solo accesso. Council conserva il livello di sforzo che scegli anche quando è Basso. Se la risposta richiede più ragionamento puoi alzarlo.
- **Claude pensa, ChatGPT fa** salta il piano per saluti, brevi definizioni, traduzioni semplici, domande in cui basta guardare (“cosa c'è in questa cartella”) e altre richieste immediate. Dopo un piano riuscito, la sessione prosegue con ChatGPT. Il pulsante sotto il campo di testo permette di richiamare o escludere Claude.
- **Bilanciata** è la cronologia predefinita anche per le chat già salvate senza una preferenza. Invia fino a 48.000 caratteri dei messaggi passati, privilegiando gli scambi recenti e, quando c’è spazio, l’inizio della conversazione. Può omettere dettagli intermedi. La cronologia salvata rimane intera.
- **Estesa** porta questo limite a 400.000 caratteri. Usala se il lavoro dipende da dettagli lontani, oppure riporta il vincolo essenziale nel messaggio. I limiti dei singoli modelli continuano a valere.
- Il limite di cronologia si applica al testo passato. La domanda corrente, gli allegati, le istruzioni e gli scambi della discussione in corso si conteggiano separatamente. La lunghezza massima della risposta finale rimane invariata.
- **Bot** usa fino a 48.000 caratteri di cronologia per le risposte e 12.000 per le attività automatiche. Un promemoria creato in demo resta simulato anche se nel frattempo disattivi la demo.
- **Code nel cloud** riduce il contesto precedente quando occorre e segnala se la richiesta attuale supera lo spazio disponibile.

Per confrontare i consumi effettivi controlla i token in ingresso e in uscita sotto i messaggi. Il risparmio dipende dal modello, dagli allegati, dalla cache e dal numero di passaggi.

## Come funziona

```
Browser ──► server Next.js ──► Codex e Claude Code, con i tuoi abbonamenti
        ◄── (streaming)    ──► oppure le API di OpenAI e Anthropic, con le tue chiavi
                  │
                  └── data/council.db (SQLite)
```

Il browser non chiama mai i provider: lo fa il server. Così non ci sono problemi di CORS e le chiavi non finiscono nella pagina.

| Modalità | Interventi abituali | Come funziona |
|---|---:|---|
| Risposta diretta | 1 | Risponde il modello scelto. |
| Claude pensa, ChatGPT fa | 1 o 2 | Claude propone un piano quando serve e ChatGPT svolge il lavoro. |
| Dibattito e sintesi | 5 | Entrambi rispondono e si confrontano, poi uno scrive la risposta finale. |
| Avvocato del diavolo | 3 | Uno risponde, l’altro cerca errori e il primo scrive la risposta finale. |

Con entrambi i modelli collegati, la prima sessione propone **Claude pensa, ChatGPT fa**. Con un solo modello collegato propone **Risposta diretta**. Per le sessioni successive Council riprende la configurazione precedente quando è compatibile.

### Cosa aggiunge Council

I modelli lavorano con le loro istruzioni, i loro strumenti e lo sforzo che scegli tu. In **Risposta diretta** il modello riceve solo la tua domanda. Negli altri casi Council fa solo passare i messaggi dall'uno all'altro, con queste frasi (sono tutte in `src/server/prompts.ts`):

- **A Claude, dopo la tua domanda:** “Decidi come procedere: il lavoro lo fa ChatGPT.” In Code lo stesso, con Codex. Per consumare meno, mentre decide ha solo gli strumenti per leggere i file; in Chat e con i bot non cerca sul web, lo fa chi risponde.
- **A chi lavora, dopo la tua domanda:** “Claude propone di procedere così:” e il testo di Claude.
- **Dibattito e Avvocato del diavolo:** “Claude ha risposto così: … Cosa ne pensi?” oppure “Cosa c'è di sbagliato?”, poi “Scrivi la risposta finale.”

Restano due eccezioni, perché senza non funzionerebbero:

- **Bot:** ricevono il tuo incarico, l'ora, i loro appunti e il modo per salvare appunti e promemoria.
- **Cloud:** ricevono il punto di partenza, i lavori precedenti e come consegnare il risultato su GitHub.

Per sicurezza, in Chat e con i bot i modelli non possono usare i file e i comandi del tuo computer. In Code valgono i permessi che scegli.

**Web:** con gli abbonamenti, in Chat i modelli cercano sul web quando serve un'informazione aggiornata. Con le chiavi API no, perché ogni ricerca si paga a parte.

**Tavola rotonda** mostra gli scambi come una chat: ChatGPT a sinistra, Claude a destra. Si chiude quando arriva la risposta; premila per rileggerla. In Code e con i bot funziona allo stesso modo.

La discussione gira sul server: se chiudi la pagina continua, e quando torni la ritrovi.

**Se qualcosa va storto**

- In **Risposta diretta**, se il modello fallisce, Council mostra l’errore. Nelle modalità collaborative può intervenire l’altro modello con un avviso.
- Problema che puoi risolvere solo tu (accesso, chiave, credito, modello non disponibile): la discussione si ferma subito, per non spendere altri token.

### Cartelle

```
src/
  app/           pagine e API (api/…)
  components/    interfaccia
  lib/           codice condiviso tra browser e server
    catalog.ts     modelli, prezzi, livelli di sforzo
    task.ts        riconosce i messaggi in cui non c'è nulla da decidere
    turn.ts        stato di una discussione
    bots.ts        orari, limiti e formato delle risposte dei bot
    code.ts        stato e permessi della modalità Code
    split.ts       legge le vecchie conversazioni con il lavoro diviso
    plan.ts        uso con gli abbonamenti
    cloud.ts       cosa serve per lavorare nel cloud
    look.ts        ambienti e colori scelti dall'utente
    tokens.ts      somme dei token usati
    limits.ts      quanto è stato usato degli abbonamenti
  instrumentation.ts   avvia la sveglia dei bot insieme al server
  server/        solo server
    council.ts     regia della discussione
    prompts.ts     frasi con cui i modelli si passano i messaggi
    providers.ts   chiamate a OpenAI e Anthropic
    plan-callers.ts   chat e bot con gli abbonamenti
    plan-programs.ts  avvia Claude Code e Codex, controlla gli accessi
    demo.ts        discussione simulata
    runs.ts        discussioni in corso
    meter.ts       conta i token in diretta
    follow.ts      li mostra mentre un intervento lavora
    plan-limits.ts legge i limiti degli abbonamenti
    bots.ts        lavoro dei bot e sveglia
    bot-together.ts  ChatGPT e Claude insieme in un bot
    bot-prompts.ts, bot-providers.ts, bot-demo.ts
    code.ts        lavori della modalità Code
    code-agents.ts Claude Agent e Codex
    code-together.ts, code-step.ts  lavoro a due
    code-prompts.ts  consegna del lavoro nel cloud
    code-cloud.ts  regia del lavoro nel cloud
    cloud-agents.ts  avvia Claude e Codex nel cloud
    github.ts      repository, rami e richieste di modifica
    code-access.ts chi può usarla e su quali cartelle
    code-demo.ts   lavoro simulato
    oauth.ts       accesso con Google e GitHub
    db.ts, crypto.ts, keys.ts, http.ts
tests/
```

### Modifiche frequenti

- **Modelli o prezzi nuovi:** `src/lib/catalog.ts`.
- **Frasi con cui si passano i messaggi:** `src/server/prompts.ts`.
- **Consegna del lavoro nel cloud:** `src/server/code-prompts.ts`.
- **Cosa ricevono i bot:** `src/server/bot-prompts.ts`. I modelli pronti sono in `src/components/BotDialog.tsx`.
- **Quando Claude non viene chiamato:** `src/lib/task.ts`. Chi pensa e chi fa: `BRAIN` e `HAND` in `src/lib/catalog.ts`.
- **Ambienti e colori tra cui scegliere:** `src/lib/look.ts`.
- **Vetro e animazioni:** `src/app/globals.css`. Lo sfondo è in `src/components/Lights.tsx`.

I livelli di sforzo diventano `reasoning.effort` per OpenAI e `output_config.effort` per Anthropic. Ogni modello mostra solo quelli che accetta, elencati in `catalog.ts`:

| Livello | Dove |
|---|---|
| Nessuno | GPT-6.1 Terra e GPT-6 Luna, non in Codex |
| Basso, Medio, Alto, Molto alto, Massimo | tutti i modelli |
| Ultra: divide il lavoro tra più agenti | solo Codex, tranne GPT-6 Luna |
| Continuo: lavora a lungo da solo | solo Codex con GPT-6.3 Astra |

Con Molto alto e Massimo ogni intervento può durare fino a 60 minuti invece di 15 (`COUNCIL_STEP_TIMEOUT_MS`). Con Ultra il costo mostrato potrebbe non comprendere gli agenti aggiuntivi.
I modelli Claude attuali non accettano più un numero fisso di token di ragionamento.

## Sicurezza e dati

- Le password sono salvate come hash (scrypt), le chiavi API e i token di GitHub e dell'attività di Claude cifrati (AES-256-GCM).
- La chiave di cifratura è in `data/secret.key`, oppure in `COUNCIL_SECRET`. Se la perdi, basta reinserire le chiavi API.
- La cartella `data/` contiene tutto: fanne una copia e non pubblicarla. È già esclusa da Git.
- Con le chiavi API, a OpenAI si chiede di non conservare le conversazioni (`store: false`). Claude Opus 5.6 e Fable 5.2 richiedono che Anthropic conservi i dati per 30 giorni.
- Se i filtri di sicurezza di un modello Claude bloccano una domanda, Anthropic può far rispondere un altro suo modello. In quel caso nella conversazione vedi il nome di quello che ha risposto.

## Pubblicarla online

- Imposta `COUNCIL_PLAN=off`: gli abbonamenti sono per uso personale, sul tuo computer.
- La modalità Code resta spenta: lavorerebbe sui file del server. Lasciala così.
- Serve un server sempre acceso con disco permanente e **un solo processo**: un VPS, oppure un contenitore con un volume. Le piattaforme serverless come Vercel non vanno bene senza sostituire SQLite e `runs.ts`.
- Usa HTTPS e imposta `COUNCIL_SECRET` (vedi `.env.example`).
- Se davanti c'è un proxy, deve accettare richieste fino a 60 MB, altrimenti gli allegati grandi non partono (in nginx `client_max_body_size 60m`).
- Per l'accesso con Google e GitHub imposta `COUNCIL_URL` e registra gli indirizzi di ritorno del sito pubblico. Per GitHub conviene creare una seconda app, separata da quella di prova.
- Chiunque raggiunga l'indirizzo può creare un account. Ognuno usa solo le proprie chiavi, ma se l'app è solo per te mettila dietro una VPN o una password del proxy.

## Limiti noti

- Non c'è il recupero della password.
- I costi sono stime. Non considerano i prezzi maggiorati che alcuni modelli applicano ai testi molto lunghi.
- Di audio e video i modelli conoscono solo la trascrizione e alcuni fotogrammi.
- La modalità Code non è provata su Windows.
- L'uso con gli abbonamenti e Code nel cloud sono stati provati con servizi simulati, non ancora con account veri.

## Controlli

```bash
npm test            # motore, bot, codice, provider, accessi, errori, cifratura
npm run typecheck
```

I test non usano chiavi o accessi reali e non spendono nulla.
