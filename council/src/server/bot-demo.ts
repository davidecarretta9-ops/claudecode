import { describeSchedule, wallTime, type Bot, type EntryKind, type Reminder } from '@/lib/bots';
import type { BotCaller } from './bot-providers';
import { sleep } from './demo';

// Modalità demo dei bot: testi già scritti che mostrano il funzionamento, senza inventare notizie.

const two = (n: number) => String(n).padStart(2, '0');

function script(bot: Bot, kind: EntryKind, message: string, due: Reminder[]): string {
  if (kind === 'intro') {
    return `<messaggio>
Ciao, sono **${bot.name}**. Ho letto l'incarico e me ne occupo io. Controlli: ${describeSchedule(bot.schedule).toLowerCase()}.

Sei in modalità demo: i miei messaggi sono esempi. Prova a scrivermi “ricordami tra 1 minuto di bere un bicchiere d'acqua”.
</messaggio>
<memoria>- Modalità demo: nessuna informazione reale raccolta.</memoria>`;
  }
  if (kind === 'reminder') {
    return `<messaggio>\nÈ l'ora: ${due.map((r) => r.text).join(', ')}.\n</messaggio>`;
  }
  if (kind === 'check') {
    // Uno su due resta in silenzio, per far vedere anche quel caso.
    return Math.floor(Date.now() / 1000) % 2
      ? '<nessuna_novita>Esempio: ho controllato e non c’è nulla che valga un messaggio.</nessuna_novita>'
      : `<messaggio>
**Esempio di segnalazione.** Con le tue chiavi API qui troveresti ciò che ho scoperto, con i link alle fonti.

Il mio incarico: ${bot.instructions.split('\n')[0].slice(0, 160)}
</messaggio>`;
  }
  const soon = /\btra (\d{1,3}|un) minut[oi](?: di)? ?(.*)/i.exec(message);
  if (soon) {
    const at = Date.now() + (Number(soon[1]) || 1) * 60_000;
    const w = wallTime(at, bot.timezone);
    const what = soon[2].replace(/[.!?\s]+$/, '') || 'il promemoria che mi hai chiesto';
    return `<messaggio>\nVa bene, te lo ricordo.\n</messaggio>
<semplice/>
<promemoria quando="${w.year}-${two(w.month)}-${two(w.day)}T${two(w.hour)}:${two(w.minute)}">${what}</promemoria>`;
  }
  return `<messaggio>
Ho ricevuto: “${message.slice(0, 200)}”.

In modalità demo non posso rispondere davvero. Collega le chiavi API dalle impostazioni e ci lavoro sul serio.
</messaggio>`;
}

export const demoBotCaller = (bot: Bot, kind: EntryKind, message: string, due: Reminder[]): BotCaller => {
  const text = script(bot, kind, message, due);
  const say = (req: Parameters<BotCaller>[0]) => {
    if (req.stage === 'split' && !text.includes('<semplice/>'))
      return '<divisione>{"parti": [{"chi": "ChatGPT", "cosa": "Cercare le informazioni"}, {"chi": "Claude", "cosa": "Scegliere ciò che conta"}]}</divisione>';
    if (req.stage === 'agree') return 'Esempio: qui dico se il piano va bene o cosa cambierei.\n\nVERDETTO: CONCORDO';
    return req.stage === 'part' ? 'Esempio: qui scrivo all’altro cosa ho trovato nella mia parte.' : text;
  };
  return async (req) => {
    await sleep(req.stage && req.provider === 'anthropic' ? 1300 : 900, req.signal);
    if (kind === 'check' && req.web && (!req.stage || req.stage === 'part')) {
      req.onSearch('esempio di ricerca');
      await sleep(1800, req.signal);
    }
    return {
      text: say(req),
      usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      paidSearches: 0,
      sources: [],
      truncated: false,
    };
  };
};
