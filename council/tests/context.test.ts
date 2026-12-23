import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, expect, it, vi } from 'vitest';
import { chatTeam, DEFAULT_CONFIG } from '@/lib/catalog';
import type { Attachment } from '@/lib/attachments';
import { ask, callerFor } from '@/server/ask';
import * as db from '@/server/db';
import { saveUpload } from '@/server/files';
import { chatHistory } from '@/server/history';
import { storeKey } from '@/server/keys';
import type { CallRequest } from '@/server/providers';
import { liveTurn } from '@/server/runs';

const uid = 'solo-openai';
const config = { ...DEFAULT_CONFIG, mode: 'direct', writer: 'openai' } as const;

beforeAll(() => {
  process.env.COUNCIL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'council-context-'));
  db.createUser(uid, 'test@example.org', 'x');
  storeKey(uid, 'openai', 'finta');
});

it('nella modalità diretta basta la chiave del modello selezionato', async () => {
  await expect(callerFor(uid, chatTeam(config))).resolves.toMatchObject({ demo: false });
  await expect(callerFor(uid, chatTeam({ ...config, writer: 'anthropic' }))).rejects.toThrow(/Anthropic/);
});

it('mantiene inizio e fine di una chat lunga e permette di estenderla', () => {
  const all = Array.from({ length: 100 }, (_, i) => ({ question: String(i).padStart(10, '0'), answer: 'a'.repeat(2990) }));
  const { past, reduced } = chatHistory(all);
  expect(reduced).toBe(true);
  expect(past).toEqual([all[0], ...all.slice(-15)]);
  expect(past.reduce((n, p) => n + p.question.length + p.answer.length, 0)).toBe(48000);
  expect(chatHistory(all, 'extended')).toEqual({ past: all, reduced: false });
});

it('invia tutta la richiesta attuale e recupera una sola volta la versione più recente del file citato', async () => {
  const chat = db.createChat(uid, 'lunga', 'prova', config);
  async function file(text: string) {
    const form = new FormData();
    form.set('meta', JSON.stringify({ kind: 'file', name: 'dati.txt' }));
    form.set('original', new Blob([text]), 'dati.txt');
    return saveUpload(uid, false, form);
  }
  function save(i: number, attachments: Attachment[] = [], demo = false) {
    db.saveTurn({
      id: String(i), chatId: chat.id, question: 'Domanda ' + i, status: 'done', attachments, demo, config,
      createdAt: i, notices: [], steps: [{ id: 's1', phase: 3, role: 'synthesis', provider: 'openai', model: config.openaiModel,
        effort: 'medium', status: 'done', startedAt: i, text: 'inizio' + 'x'.repeat(55000) + 'fine' }],
    });
  }
  save(1, [await file('VECCHIO')]);
  save(2, [await file('AGGIORNATO')]);
  save(3);
  save(4, [await file('SIMULATO')], true);
  const calls: CallRequest[] = [];
  const question = 'Analizza DATI.txt ' + 'y'.repeat(75000) + ' e restituisci una tabella';
  const turn = ask(chat, question, [], {
    userId: uid, demo: false, call: async (req) => {
      calls.push(req);
      return { text: 'Fatto', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, truncated: false };
    },
  });
  await vi.waitFor(() => expect(liveTurn(turn.id)).toBeUndefined());
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ question, instruction: '', history: [{ question: 'Domanda 3', answer: expect.stringMatching(/^inizio.*fine$/s) }] });
  const body = JSON.stringify(calls[0]);
  expect(body.match(/AGGIORNATO/g)).toHaveLength(1);
  expect(body).not.toMatch(/VECCHIO|SIMULATO/);
  expect(turn.notices[0]).toContain('Estesa');
});
