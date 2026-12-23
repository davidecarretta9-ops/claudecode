import type { Attachment } from './attachments';
import type { BotConfig, BotEntry, BotSummary } from './bots';
import type { CloudKey, CloudLinks } from './cloud';
import type { CodeConfig, CodeSessionSummary, CodeTask } from './code';
import type { PlanLinks } from './plan';
import type { Social } from './social';
import type { TokenReport } from './tokens';
import type { ChatSummary, Provider, SessionConfig, Turn, User } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, data?: unknown, keepalive?: boolean): Promise<T> {
  return request<T>(path, {
    method,
    keepalive,
    headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch (e) {
    if (init.signal?.aborted) throw e;
    throw new ApiError(0, 'Il server di Council non risponde. Controlla la connessione e riprova.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json?.error ?? 'Richiesta non riuscita. Riprova.');
  return json as T;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Richiesta non riuscita. Riprova.');

type UserRes = { user: User };
type BotRes = { bot: BotSummary };
type BotThread = { bot: BotSummary; entries: BotEntry[] };
type CodeRes = { session: CodeSessionSummary };
export type FolderList = { path: string; parent: string | null; usable: boolean; git: boolean; folders: string[] };
export type Repo = { name: string; base: string };
type LinksRes = { links: CloudLinks };
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const api = {
  login: (email: string, password: string) => call<UserRes>('POST', '/auth/login', { email, password }),
  register: (email: string, password: string) => call<UserRes>('POST', '/auth/register', { email, password }),
  logout: () => call('POST', '/auth/logout'),
  unlinkSocial: (p: Social) => call<UserRes>('DELETE', `/auth/oauth/${p}`),
  /** `keepalive`: arriva al server anche se la pagina si sta chiudendo. */
  updateMe: (patch: Partial<Pick<User, 'demo' | 'onboarded' | 'showMetrics' | 'look' | 'source'>>) =>
    call<UserRes>('PATCH', '/me', patch, true),
  saveKey: (p: Provider, key: string) => call<UserRes>('PUT', `/keys/${p}`, { key }),
  checkKey: (p: Provider) => call('POST', `/keys/${p}`),
  removeKey: (p: Provider) => call<UserRes>('DELETE', `/keys/${p}`),
  tokens: (ref: string | null) => call<TokenReport>('GET', ref ? `/tokens?di=${encodeURIComponent(ref)}` : '/tokens'),
  plan: () => call<{ links: PlanLinks }>('GET', '/plan'),
  createChat: (config: SessionConfig, question: string, files: string[], guide?: boolean) =>
    call<{ chat: ChatSummary; turn: Turn }>('POST', '/chats', { config, question, files, guide }),
  chat: (id: string) => call<{ chat: ChatSummary; turns: Turn[] }>('GET', `/chats/${id}`),
  updateChat: (id: string, patch: { title?: string; config?: SessionConfig }) =>
    call<{ chat: ChatSummary }>('PATCH', `/chats/${id}`, patch),
  deleteChat: (id: string) => call('DELETE', `/chats/${id}`),
  ask: (id: string, body: { question: string; files: string[]; guide?: boolean } | { retry: true }) =>
    call<{ turn: Turn; replaced?: string }>('POST', `/chats/${id}/turns`, body),
  stop: (turnId: string) => call('POST', `/turns/${turnId}/stop`),
  /** `body` contiene il file già preparato dal browser. */
  upload: (body: FormData, signal: AbortSignal) => request<{ file: Attachment }>('/files', { method: 'POST', body, signal }),
  discardFile: (id: string) => call('DELETE', `/files/${id}`),
  transcribe: (body: Blob, signal: AbortSignal) =>
    request<{ text: string; cost: number }>('/transcribe', { method: 'POST', body, signal }),
  bots: () => call<{ bots: BotSummary[] }>('GET', '/bots'),
  bot: (id: string) => call<BotThread>('GET', `/bots/${id}`),
  createBot: (config: BotConfig) => call<BotRes>('POST', '/bots', { config, timezone: timezone() }),
  updateBot: (
    id: string,
    patch: { config?: BotConfig; memory?: string; active?: boolean; removeReminders?: string[] },
  ) => call<BotRes>('PATCH', `/bots/${id}`, { ...patch, timezone: timezone() }),
  deleteBot: (id: string) => call('DELETE', `/bots/${id}`),
  tellBot: (id: string, text: string, files: string[]) =>
    call<BotThread>('POST', `/bots/${id}/messages`, { text, files }),
  botAction: (id: string, action: 'check' | 'retry' | 'stop' | 'read') =>
    call<BotThread>('POST', `/bots/${id}/actions`, { action }),
  startCode: (config: CodeConfig, prompt: string, files: string[], guide?: boolean) =>
    call<CodeRes & { task: CodeTask }>('POST', '/code', { config, prompt, files, guide }),
  code: (id: string) => call<CodeRes & { tasks: CodeTask[] }>('GET', `/code/${id}`),
  updateCode: (id: string, patch: { title?: string; config?: CodeConfig }) => call<CodeRes>('PATCH', `/code/${id}`, patch),
  deleteCode: (id: string) => call('DELETE', `/code/${id}`),
  continueCode: (id: string, prompt: string, files: string[], guide?: boolean) =>
    call<CodeRes & { task: CodeTask }>('POST', `/code/${id}/tasks`, { prompt, files, guide }),
  codeChanges: (id: string) => call<{ diff: string | null }>('GET', `/code/${id}/changes`),
  cloud: () => call<LinksRes>('GET', '/cloud'),
  linkCloud: (what: CloudKey, value: string) => call<LinksRes>('PUT', `/cloud/${what}`, { value }),
  unlinkCloud: (what: CloudKey) => call<LinksRes>('DELETE', `/cloud/${what}`),
  repos: () => call<{ repos: Repo[] }>('GET', '/cloud/repos'),
  branches: (repo: string) => call<{ branches: string[] }>('GET', `/cloud/repos?rami=${encodeURIComponent(repo)}`),
  /** Apre la richiesta di modifica su GitHub. */
  pullCode: (id: string) => call<{ task: CodeTask }>('POST', `/code/${id}/pull`),
  stopCode: (taskId: string) => call('POST', `/code/tasks/${taskId}/stop`),
  answerCode: (taskId: string, ask: string, answer: { allow: boolean; always?: boolean; auto?: boolean }) =>
    call('POST', `/code/tasks/${taskId}/answer`, { ask, ...answer }),
  folders: (path?: string) => call<FolderList>('GET', `/code/folders${path ? `?path=${encodeURIComponent(path)}` : ''}`),
};
