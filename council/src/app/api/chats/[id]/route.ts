import { parseConfig } from '@/lib/catalog';
import { deleteChat, getChat, listTurns, updateChat } from '@/server/db';
import { removeFilesOf } from '@/server/files';
import { authed, body, HttpError } from '@/server/http';
import { liveTurn, stopRun } from '@/server/runs';

type Params = { id: string };

function find(userId: string, id: string) {
  const chat = getChat(userId, id);
  if (!chat) throw new HttpError(404, 'Sessione non trovata.');
  return chat;
}

export const GET = authed<Params>(async (_req, userId, { id }) => {
  const chat = find(userId, id);
  return Response.json({ chat, turns: listTurns(id, liveTurn) });
});

export const PATCH = authed<Params>(async (req, userId, { id }) => {
  find(userId, id);
  const data = await body(req);
  if (data.title !== undefined) {
    const title = String(data.title).trim().slice(0, 120);
    if (!title) throw new HttpError(400, 'Il titolo non può essere vuoto.');
    updateChat(id, { title });
  }
  if (data.config !== undefined) {
    const config = parseConfig(data.config);
    if (!config) throw new HttpError(400, 'Configurazione non valida.');
    updateChat(id, { config });
  }
  return Response.json({ chat: getChat(userId, id) });
});

export const DELETE = authed<Params>(async (_req, userId, { id }) => {
  find(userId, id);
  for (const t of listTurns(id, liveTurn)) stopRun(t.id);
  deleteChat(id);
  removeFilesOf(id);
  return Response.json({ ok: true });
});
