import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { ONLY_FILES, type Attachment } from '@/lib/attachments';
import { COMPANY_NAME, otherProvider } from '@/lib/catalog';
import { inCloud } from '@/lib/cloud';
import { AGENT_NAME, applyCodeEvent, clip, folderName, type Ask, type CodeConfig, type CodeEvent, type CodeSession, type CodeSessionSummary, type CodeTask } from '@/lib/code';
import { titleFrom } from '@/lib/turn';
import type { AppError, Provider } from '@/lib/types';
import { parseQuestion } from './ask';
import { pendingChanges, workFolder } from './code-access';
import { agentsDir, planMemories } from './agent-env';
import { claudeAgent, codexAgent, type Agent, type Answer, type StageCall } from './code-agents';
import { prepareBrief } from './code-brief';
import { go } from './code-prompts';
import { demoAgent } from './code-demo';
import { cloudKeys, finalText, inShort, openCloud, type Cloud, type CloudKeys } from './code-cloud';
import { addUsage } from '@/lib/tokens';
import { roomier } from '@/lib/limits';
import { planUses } from './plan-limits';
import { workTogether } from './code-together';
import {
  deleteCodeSession,
  getAgentMemories,
  getUser,
  insertCodeSession,
  listCodeSessions,
  listCodeTasks,
  saveCodeSession,
  saveCodeTask,
  setAgentMemory,
  type AgentMemory,
  touchCodeSession,
} from './db';
import { CouncilError } from './errors';
import { agentFiles, claim, removeFilesOf, type AgentFiles } from './files';
import { compare, openPull } from './github';
import { HttpError } from './http';
import { loadKey } from './keys';
import { openMeter } from './meter';
import { assertPlan } from './plan-programs';

// Come le discussioni, i lavori girano sul server: se chiudi la pagina vanno avanti.

interface Run {
  task: CodeTask;
  abort: AbortController;
  listeners: Set<(ev: CodeEvent) => void>;
  answer?: { id: string; resolve: (a: Answer) => void };
  savedAt: number;
  /** Si risolve quando l'agente si è davvero fermato. */
  done?: Promise<void>;
}

const g = globalThis as unknown as { __councilCode?: Map<string, Run> };
const runs = (g.__councilCode ??= new Map<string, Run>());

const MAX_RUNNING = 3;
const SAVE_EVERY = 2000;

export const liveTask = (id: string): CodeTask | undefined => runs.get(id)?.task;
const runOf = (sessionId: string) => [...runs.values()].find((r) => r.task.sessionId === sessionId);

export function summaryOf(s: CodeSession): CodeSessionSummary {
  const run = runOf(s.id);
  return { ...s, runningId: run?.task.id, asking: !!run?.task.ask };
}
export const codeSummaries = (userId: string) => listCodeSessions(userId).map(summaryOf);

/** Una cartella dentro l'altra: due agenti si pesterebbero i piedi. */
const overlap = (a: string, b: string) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

const AGENTS: Record<Provider, Agent> = { openai: codexAgent, anthropic: claudeAgent };

interface Crew {
  demo: boolean;
  /** Lavora con gli abbonamenti: succede sempre nel cloud, sul computer se l'utente l'ha scelto. */
  plan?: boolean;
  keys: Partial<Record<Provider, string>> & { cloud?: CloudKeys };
}

async function crewFor(userId: string, { provider, partner, cloud }: CodeConfig): Promise<Crew> {
  const user = getUser(userId);
  const team = partner ? [provider, otherProvider(provider)] : [provider];
  if (user?.demo) return { demo: true, keys: {} };
  if (cloud) return { demo: false, plan: true, keys: { cloud: await cloudKeys(userId, team) } };
  if (user?.source === 'plan') {
    await assertPlan(team);
    return { demo: false, plan: true, keys: {} };
  }
  const keys: Crew['keys'] = {};
  for (const p of team) {
    const key = loadKey(userId, p);
    if (!key) {
      throw new HttpError(
        409,
        `Per usare ${AGENT_NAME[p]} serve la chiave API di ${COMPANY_NAME[p]}. Aggiungila dalle impostazioni o attiva la modalità demo.`,
      );
    }
    keys[p] = key;
  }
  return { demo: false, keys };
}

/** Controlla tutto prima di creare qualcosa: un errore non deve lasciare sessioni vuote. */
function prepare(crew: Crew, sessionId: string | null, config: CodeConfig, files: unknown) {
  if (config.cloud && Array.isArray(files) && files.length) {
    throw new HttpError(400, 'Nel cloud non si possono allegare file: aggiungili al repository, oppure lavora sul computer.');
  }
  // Nel cloud ogni lavoro ha i suoi rami: lo stesso repository può averne più d'uno in corso.
  const folder = config.cloud ? config.folder : workFolder(config.folder);
  if (sessionId && runOf(sessionId)) throw new HttpError(409, 'L’agente sta ancora lavorando. Aspetta che finisca o interrompilo.');
  if (runs.size >= MAX_RUNNING) throw new HttpError(409, `Ci sono già ${MAX_RUNNING} lavori in corso. Aspetta che uno finisca.`);
  if (!config.cloud && [...runs.values()].some((r) => !r.task.demo && !crew.demo && !r.task.config.cloud && overlap(r.task.config.folder, folder))) {
    throw new HttpError(409, `Un altro agente sta già lavorando in “${folderName(folder)}”. Aspetta che finisca.`);
  }
  return { ...crew, config: { ...config, folder } };
}

export async function startSession(userId: string, raw: CodeConfig, text: unknown, files?: unknown) {
  const ready = prepare(await crewFor(userId, raw), null, raw, files);
  // Prima il testo: se non va bene gli allegati devono restare disponibili per riprovare.
  parseQuestion(text, Array.isArray(files) ? files : []);
  const now = Date.now();
  const id = randomUUID();
  const attachments = claim(userId, id, files, ready.demo);
  const prompt = parseQuestion(text, attachments);
  const session: CodeSession = { id, title: titleFrom(prompt || attachments[0].name), config: ready.config, createdAt: now, updatedAt: now };
  insertCodeSession(userId, session);
  const task = start(userId, session, prompt, attachments, ready);
  return { session: summaryOf(session), task };
}

export async function continueSession(userId: string, session: CodeSession, text: unknown, files?: unknown) {
  const ready = prepare(await crewFor(userId, session.config), session.id, session.config, files);
  const attachments = claim(userId, session.id, files, ready.demo);
  const task = start(userId, session, parseQuestion(text, attachments), attachments, ready);
  touchCodeSession(session.id);
  return { session: summaryOf({ ...session, updatedAt: Date.now() }), task };
}

/** Agenti e cartella restano quelli iniziali: la memoria del lavoro dipende da loro. Se sono in due, può cambiare chi scrive. */
export function configureSession(session: CodeSession, patch: { title?: string; config?: CodeConfig }): CodeSessionSummary {
  const { config } = patch;
  const was = session.config;
  if (
    config &&
    (config.folder !== was.folder || !config.cloud !== !was.cloud || !config.partner !== !was.partner || (!was.partner && config.provider !== was.provider))
  ) {
    throw new HttpError(400, 'Per cambiare agenti o progetto apri una nuova sessione.');
  }
  const next = { ...session, title: patch.title ?? session.title, config: config ?? session.config };
  saveCodeSession(next);
  return summaryOf(next);
}

function start(
  userId: string,
  session: CodeSession,
  prompt: string,
  attachments: Attachment[],
  { demo, plan, keys, config }: Crew & { config: CodeConfig },
): CodeTask {
  const earlier = demo ? [] : listCodeTasks(session.id, liveTask).flatMap((t) => t.attachments ?? []);
  const task: CodeTask = {
    id: randomUUID(),
    sessionId: session.id,
    prompt,
    ...(attachments.length && { attachments }),
    config,
    demo,
    ...(plan && { plan }),
    status: 'running',
    items: [],
    notices: [],
    createdAt: Date.now(),
  };
  const run: Run = { task, abort: new AbortController(), listeners: new Set(), savedAt: Date.now() };
  const { signal } = run.abort;
  runs.set(task.id, run);
  saveCodeTask(task);

  const emit = (ev: CodeEvent) => {
    if (runs.get(task.id) !== run) return; // già concluso
    run.task = applyCodeEvent(run.task, ev);
    // Un lavoro può avere centinaia di passaggi: su disco si salva ogni tanto e nei momenti importanti.
    if (ev.type === 'end' || ev.type === 'ask' || Date.now() - run.savedAt > SAVE_EVERY) {
      run.savedAt = Date.now();
      saveCodeTask(run.task);
    }
    if (ev.type === 'end') {
      touchCodeSession(session.id);
      runs.delete(task.id);
    }
    for (const listener of run.listeners) listener(ev);
  };

  // Le richieste si mostrano una alla volta, anche se l'agente ne fa più d'una insieme.
  let queue: Promise<unknown> = Promise.resolve();
  /** L'utente non vuole richieste: tutto è già approvato, tranne modificare file fuori dalla cartella. */
  let auto = config.access === 'auto';
  const ask = (question: Omit<Ask, 'id'>): Promise<Answer> => {
    const next = queue.then(async (): Promise<Answer> => {
      if (signal.aborted) return { allow: false };
      if (auto) return { allow: !question.outside };
      const id = randomUUID();
      const answer = await new Promise<Answer>((resolve) => {
        run.answer = { id, resolve };
        signal.addEventListener('abort', () => resolve({ allow: false }), { once: true });
        emit({ type: 'ask', ask: { ...question, id } });
      });
      run.answer = undefined;
      auto ||= answer.allow && !!answer.auto;
      emit({ type: 'ask', ask: null });
      return answer;
    });
    queue = next;
    return next;
  };

  let files: AgentFiles | undefined;
  /** Chi ha già visto le immagini allegate: le ricorda, non serve rimandarle. */
  const seen = new Set<Provider>();
  let cloud: Cloud | undefined;
  const runAgent = async (provider: Provider, call: StageCall) => {
    if (cloud) return cloud.run(provider, call);
    let memory = demo || call.fresh ? null : (getAgentMemories(session.id)[provider] ?? null);
    if (memory && !memory.plan !== !plan) {
      // I ricordi stanno nell'account con cui l'agente ha lavorato.
      memory = null;
      emit({ type: 'notice', text: `${AGENT_NAME[provider]} riparte senza ricordare i lavori precedenti: è cambiato il modo in cui è collegato.` });
    }
    /** La conversazione di chi lavora senza ricordi: finito, si cancella. */
    let leftover: string | undefined;
    const meter = demo ? undefined : openMeter({ userId, area: 'code', ref: session.id, plan }, provider);
    try {
      await (demo ? demoAgent : AGENTS[provider])({
        ...call,
        granted: config.access,
        emit: (ev) => {
          if (ev.type === 'usage') meter?.set(ev.usage);
          call.emit(ev);
        },
        onUsage: meter?.set,
        files: files && { ...files, images: seen.has(provider) ? [] : files.images },
        apiKey: plan ? null : (keys[provider] ?? ''),
        memory,
        remember: (memory) => {
          if (!call.fresh) setAgentMemory(session.id, provider, memory);
          else if (memory) leftover = memory.id;
        },
      });
    } finally {
      meter?.close();
      if (leftover) await forget([leftover]).catch(console.error);
    }
    if (!call.fresh) seen.add(provider);
  };

  run.done = (async () => {
    let error: AppError | undefined;
    try {
      // In demo gli agenti non leggono nulla.
      if (!demo) files = await agentFiles(session.id, attachments, earlier);
      if (keys.cloud && inCloud(config)) {
        cloud = await openCloud({ sessionId: session.id, config, keys: keys.cloud, signal, emit, earlier: listCodeTasks(session.id, liveTask).filter((t) => t.id !== task.id) });
      }
      const request = [prompt || ONLY_FILES, files?.note].filter(Boolean).join('\n\n');
      // Nel cloud ogni agente riparte da zero e Claude è quello che consegna meglio: il margine non sposta la scelta.
      const spare = plan && config.partner && !config.cloud ? roomier(planUses()) : null;
      const forgotten = demo || cloud ? [] : await dropCold(session.id);
      const history = forgotten.includes(config.provider) ? inShort(listCodeTasks(session.id, liveTask).filter((t) => t.id !== task.id)) : '';
      const brief = await prepareBrief({ config, request, history, signal, roomier: spare, emit, ask, run: (call) => runAgent(call.config.provider, call) });
      // Chi lavora comunica solo la propria spesa: si aggiunge quella del prompt.
      const { usage: spent } = brief;
      const relay: StageCall['emit'] = (ev) =>
        emit(ev.type === 'usage' && spent ? { ...ev, usage: addUsage(ev.usage, spent), cost: ev.cost + brief.cost } : ev);
      if (config.partner) {
        // In demo la cartella non si legge nemmeno.
        const changes = () => (demo ? Promise.resolve('') : (cloud ? cloud.changes() : pendingChanges(config.folder)).catch(() => null));
        await workTogether({ config, brief, signal, emit: relay, ask, changes, run: runAgent });
      } else await runAgent(config.provider, { config, prompt: brief.by && !config.cloud ? go(config.access === 'read') : brief.prompt, signal, emit: relay, ask });
    } catch (e) {
      if (!(e instanceof CouncilError)) console.error(e);
      error = e instanceof CouncilError ? e.app : { code: 'internal', message: 'Errore imprevisto durante il lavoro.' };
    }
    if (files) await rm(files.dir, { recursive: true, force: true }).catch(console.error);
    // Anche se qualcosa è andato storto: il lavoro già consegnato non deve andare perso.
    await cloud?.finish().catch(console.error);
    const ms = Date.now() - task.createdAt;
    if (signal.aborted) {
      const message = config.cloud ? 'Lavoro interrotto.' : 'Lavoro interrotto. Le modifiche già fatte restano nella cartella.';
      emit({ type: 'end', status: 'stopped', error: { code: 'stopped', message }, ms });
    } else emit({ type: 'end', status: error ? 'error' : 'done', error, ms });
  })();
  return task;
}

export function stopTask(id: string) {
  runs.get(id)?.abort.abort();
}

/** Apre su GitHub la richiesta di modifica con il lavoro della sessione. Il progetto cambia solo quando l'utente la accetta lì. */
export async function requestPull(userId: string, session: CodeSession): Promise<CodeTask> {
  const tasks = listCodeTasks(session.id, liveTask);
  const task = tasks.findLast((t) => t.result);
  if (!task?.result || !session.config.cloud) throw new HttpError(404, 'Non c’è ancora un lavoro da proporre.');
  if (runOf(session.id)) throw new HttpError(409, 'Aspetta che il lavoro finisca.');
  const token = loadKey(userId, 'github');
  if (!token) throw new HttpError(409, 'GitHub non è più collegato. Ricollegalo dalle impostazioni.');
  const pull = await openPull(token, session.config.folder, {
    title: session.title.slice(0, 200),
    body: finalText(task) || session.title,
    head: task.result.branch,
    base: session.config.cloud.base,
  });
  const next: CodeTask = { ...task, result: { ...task.result, pull: pull.url } };
  saveCodeTask(next);
  return next;
}

/** Le modifiche della sessione rispetto al ramo di partenza. */
export async function cloudChanges(userId: string, session: CodeSession): Promise<string> {
  const result = listCodeTasks(session.id, liveTask).findLast((t) => t.result)?.result;
  if (!result || !session.config.cloud) return '';
  const token = loadKey(userId, 'github');
  if (!token) throw new HttpError(409, 'GitHub non è più collegato. Ricollegalo dalle impostazioni.');
  return clip(await compare(token, session.config.folder, session.config.cloud.base, result.branch), 200_000);
}

/** Falso se la richiesta non c'è più, ad esempio perché ha già risposto un'altra scheda. */
export function answerTask(id: string, askId: string, answer: Answer): boolean {
  const pending = runs.get(id)?.answer;
  if (!pending || pending.id !== askId) return false;
  pending.resolve(answer);
  return true;
}

export function followTask(id: string, listener: (ev: CodeEvent) => void) {
  const run = runs.get(id);
  if (!run) return null;
  run.listeners.add(listener);
  return { task: run.task, unfollow: () => run.listeners.delete(listener) };
}

export function removeSession(id: string) {
  const run = runOf(id);
  run?.abort.abort();
  const before = Object.values(getAgentMemories(id));
  deleteCodeSession(id);
  removeFilesOf(id);
  if (before.length) void forget(before.map((m) => m.id), run?.done).catch(console.error);
}

/** Dopo un'ora i servizi non tengono più pronta la conversazione: riprenderla vuol dire ripagarla tutta. */
const COLD_AFTER = 60 * 60_000;
/** Sotto questa misura ripagarla costa meno che riguardare il progetto. */
const COLD_SIZE = 40_000;

export const isCold = (m: AgentMemory, now = Date.now()) => now - (m.at ?? 0) > COLD_AFTER && (m.size ?? Infinity) > COLD_SIZE;

/** Toglie i ricordi che costerebbe troppo riprendere. Restituisce di chi erano: gli si racconta in breve cosa è stato fatto. */
async function dropCold(sessionId: string): Promise<Provider[]> {
  const cold = (Object.entries(getAgentMemories(sessionId)) as [Provider, AgentMemory][]).filter(([, m]) => isCold(m));
  for (const [p] of cold) setAgentMemory(sessionId, p, null);
  if (cold.length) await forget(cold.map(([, m]) => m.id)).catch(console.error);
  return cold.map(([p]) => p);
}

async function forget(memoryIds: string[], done?: Promise<void>) {
  await done; // finché lavora, l'agente potrebbe riscriverli
  // Gli agenti tengono una copia della conversazione: i file portano il suo identificativo nel nome.
  // Con gli abbonamenti stanno nelle cartelle personali di Claude e Codex: si toccano solo quelli di Council.
  for (const dir of [agentsDir(), ...planMemories()]) {
    const files = await readdir(/* turbopackIgnore: true */ dir, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const f of files) {
      if (memoryIds.some((id) => f.name.includes(id))) await rm(path.join(f.parentPath, f.name), { recursive: true, force: true });
    }
  }
}
