import type { Attachment } from '@/lib/attachments';
import { chatTeam, parseConfig } from '@/lib/catalog';
import { ask, callerFor, parseGuide, parseQuestion } from '@/server/ask';
import { deleteTurn, getChat, listTurns, updateChat } from '@/server/db';
import { claim } from '@/server/files';
import { authed, body, HttpError } from '@/server/http';
import { liveTurn } from '@/server/runs';

/** Nuova domanda in una sessione esistente. Con `retry` sostituisce l'ultima, se non è andata a buon fine. */
export const POST = authed<{ id: string }>(async (req, userId, { id }) => {
  const chat = getChat(userId, id);
  if (!chat) throw new HttpError(404, 'Sessione non trovata.');
  if (!parseConfig(chat.config)) {
    throw new HttpError(409, 'Uno dei modelli di questa sessione non è più in elenco. Aggiorna la configurazione.');
  }
  const data = await body(req);
  const caller = await callerFor(userId, chatTeam(chat.config));
  const last = listTurns(id, liveTurn).at(-1);
  if (last?.status === 'running') throw new HttpError(409, 'I modelli stanno ancora lavorando alla domanda precedente.');

  let question: string;
  let files: Attachment[];
  if (data.retry) {
    if (!last || last.status === 'done') throw new HttpError(409, 'Non c’è nulla da riprovare.');
    if (!!last.demo !== caller.demo) throw new HttpError(409, 'La modalità è cambiata. Invia una nuova domanda.');
    question = last.question;
    files = last.attachments ?? [];
    deleteTurn(last.id);
  } else {
    parseQuestion(data.question, Array.isArray(data.files) ? data.files : []);
    files = claim(userId, id, data.files, caller.demo);
    question = parseQuestion(data.question, files);
  }
  updateChat(id, { touch: true });
  return Response.json({ turn: ask(chat, question, files, caller, data.retry ? last?.guide : parseGuide(data.guide)), replaced: data.retry ? last?.id : undefined });
});
