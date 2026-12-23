import { randomUUID } from 'node:crypto';
import { ONLY_FILES, type Attachment } from '@/lib/attachments';
import { COMPANY_NAME, PROVIDERS } from '@/lib/catalog';
import { needsGuide } from '@/lib/task';
import { finalStep } from '@/lib/turn';
import { MAX_QUESTION } from '@/lib/validation';
import type { ChatSummary, Provider, Turn } from '@/lib/types';
import { getUser, listTurns } from './db';
import { demoCaller } from './demo';
import { chatHistory } from './history';
import { materials } from './files';
import { HttpError } from './http';
import { CONFIRM_API } from '@/lib/plan';
import { loadKey } from './keys';
import { metered } from './meter';
import { planCaller } from './plan-callers';
import { assertPlan } from './plan-programs';
import { liveCaller, type Caller } from './providers';
import { liveTurn, startRun } from './runs';

/** Il testo può mancare se c'è almeno un allegato. */
export function parseQuestion(raw: unknown, files: Attachment[] = []): string {
  const q = typeof raw === 'string' ? raw.trim() : '';
  if (!q && !files.length) throw new HttpError(400, 'Scrivi una domanda.');
  if (q.length > MAX_QUESTION) throw new HttpError(400, 'La domanda è troppo lunga.');
  return q;
}

/** Cosa ha scelto l'utente per questa richiesta. Se non ha scelto, decide `needsGuide`. */
export const parseGuide = (raw: unknown) => (typeof raw === 'boolean' ? raw : undefined);

interface Voice {
  userId: string;
  call: Caller;
  demo: boolean;
  plan?: boolean;
}

/** Sceglie tra abbonamenti, chiavi API e demo. Non passa mai di nascosto da uno all'altro: se manca qualcosa c'è un errore chiaro. */
export async function callerFor(userId: string, team: Provider[] = PROVIDERS): Promise<Voice> {
  const user = getUser(userId);
  if (user?.demo) return { userId, call: demoCaller, demo: true };
  if (user?.apiConfirmationRequired) throw new HttpError(409, CONFIRM_API);
  if (user?.source === 'plan') {
    await assertPlan(team);
    return { userId, call: planCaller, demo: false, plan: true };
  }
  const keys: Partial<Record<Provider, string>> = {};
  for (const p of team) {
    const key = loadKey(userId, p);
    if (!key) throw new HttpError(409, `Manca la chiave API di ${COMPANY_NAME[p]}. Aggiungila dalle impostazioni o scegli un altro modello.`);
    keys[p] = key;
  }
  return { userId, call: liveCaller(keys), demo: false };
}

/** Avvia la discussione su una domanda e restituisce subito: il seguito arriva dallo stream. */
export function ask(chat: ChatSummary, question: string, attachments: Attachment[], { userId, call, demo, plan }: Voice, guide?: boolean): Turn {
  const before = listTurns(chat.id, liveTurn).filter((t) => !!t.demo === demo);
  const all = before.flatMap((t) => {
    const answer = t.status === 'done' ? finalStep(t)?.text : undefined;
    // Le risposte demo non devono finire nel contesto dei modelli veri.
    return answer ? [{ question: t.question || ONLY_FILES, answer, files: t.attachments }] : [];
  });
  const { past, reduced } = chatHistory(all, chat.config.context);
  const notices: string[] = [];
  if (reduced) notices.push(chat.config.context === 'extended'
    ? 'Cronologia estesa al limite. Se manca un dettaglio, riportalo nella domanda.'
    : 'Ho ridotto la cronologia precedente. Per includere più messaggi scegli Estesa nella configurazione.');
  // Un file nominato esplicitamente resta consultabile anche dopo molti turni.
  const current = new Set(attachments.map((a) => a.name.toLowerCase()));
  const names = question.toLowerCase();
  const wanted = new Map<string, Attachment>();
  for (const p of all) {
    for (const file of p.files ?? []) {
      const name = file.name.toLowerCase();
      // Se sono state caricate più versioni, usa la più recente.
      if (!current.has(name) && name && names.includes(name)) wanted.set(name, file);
    }
  }
  const keep = chat.config.context === 'extended' ? 3 : 2;
  const old = past.map((p) => p.files?.filter((a) => !current.has(a.name.toLowerCase()) && !wanted.has(a.name.toLowerCase())));
  const parts = materials([...old, [...wanted.values()], attachments], keep + 1);
  const mentioned = parts.at(-2);
  const now = parts.at(-1);
  const request = mentioned ? [...mentioned, ...(now ?? [])] : now;
  const history = past.map(({ question, answer }, i) => ({ question, answer, parts: parts[i] }));
  const turn: Turn = {
    id: randomUUID(),
    chatId: chat.id,
    question,
    ...(attachments.length && { attachments }),
    config: chat.config,
    demo,
    ...(plan && { plan }),
    ...(chat.config.mode === 'split' && { guide: needsGuide(question, attachments.length, before, guide) }),
    status: 'running',
    steps: [],
    notices,
    createdAt: Date.now(),
  };
  const counted = demo ? call : metered({ userId, area: 'chat', ref: chat.id, plan }, call);
  startRun(turn, history, request, counted);
  return turn;
}
