import { MAX_MEMORY, type Bot, type Reminder } from '@/lib/bots';

// Un bot è l'incarico scritto dall'utente. Council aggiunge solo ciò che gli serve per funzionare: l'ora, gli appunti,
// i promemoria e le sezioni con cui salvarli, lette da `parseReply` in lib/bots.ts. Nessuna regola su come rispondere.

const when = (t: number, timezone: string) =>
  new Date(t).toLocaleString('it-IT', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export const botSystem = (bot: Bot) => `Sei ${bot.name}. La persona per cui lavori ti ha dato questo incarico:

<incarico>
${bot.instructions}
</incarico>

Ciò che scrivi le arriva come messaggio in chat. Se ti servono, puoi aggiungere queste sezioni, che lei non vede:

<memoria>I tuoi appunti per le prossime volte. Sostituiscono i precedenti, massimo ${MAX_MEMORY.toLocaleString('it-IT')} caratteri.</memoria>
<promemoria quando="AAAA-MM-GGTHH:MM">Cosa fare a quell'ora: verrai svegliato, ora locale della persona.</promemoria>
<nessuna_novita>Al posto del messaggio, se in un controllo automatico non c'è nulla da dirle.</nessuna_novita>`;

function context(bot: Bot, now: number): string {
  const reminders = bot.reminders.length
    ? bot.reminders.map((r) => `- ${when(r.at, bot.timezone)}: ${r.text}`).join('\n')
    : 'Nessuno.';
  return `Adesso è ${when(now, bot.timezone)}.

<appunti>
${bot.memory || 'Nessun appunto.'}
</appunti>

<promemoria_in_attesa>
${reminders}
</promemoria_in_attesa>`;
}

export const introTask = (bot: Bot, now: number) => `${context(bot, now)}

La persona ti ha appena creato. Presentati.`;

export const replyTask = (bot: Bot, now: number, message: string) => `${context(bot, now)}

Messaggio della persona:

<messaggio_ricevuto>
${message}
</messaggio_ricevuto>`;

export const checkTask = (bot: Bot, now: number, asked: boolean) => `${context(bot, now)}

${asked ? 'La persona ti ha chiesto di controllare adesso.' : 'È l’ora di un controllo automatico.'} Svolgi l'incarico.`;

export const reminderTask = (bot: Bot, now: number, due: Reminder[]) => `${context(bot, now)}

È l'ora di ${due.length === 1 ? 'questo promemoria' : 'questi promemoria'}:

${due.map((r) => `- previsto per ${when(r.at, bot.timezone)}: ${r.text}`).join('\n')}`;

/** Nella cronologia sta al posto della richiesta, quando il bot ha scritto per primo. */
export const wokeUp = (t: number, timezone: string) => `[Nessun messaggio della persona. Ti sei svegliato da solo: ${when(t, timezone)}]`;
