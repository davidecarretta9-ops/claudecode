import { randomUUID } from 'node:crypto';
import { missingLinks } from '@/lib/cloud';
import { AGENT_NAME, clip, type CodeConfig, type CodeEvent, type CodeItem, type CodeStep, type CodeTask } from '@/lib/code';
import type { Provider } from '@/lib/types';
import { claudeCloud, cloudLinks, codexCloud, parseClaudeTask, type ClaudeTask } from './cloud-agents';
import type { StageCall } from './code-agents';
import * as prompts from './code-prompts';
import { CouncilError } from './errors';
import { branchHead, branchNames, compare, dropBranch, findPull, isBranch, isRepo, moveBranch } from './github';
import { HttpError } from './http';
import { loadKey } from './keys';

export interface CloudKeys {
  github: string;
  claude?: ClaudeTask;
}

/** Tutto ciò che serve per lavorare nel cloud, oppure un messaggio che dice cosa manca. */
export async function cloudKeys(userId: string, team: Provider[]): Promise<CloudKeys> {
  const missing = missingLinks(await cloudLinks(userId), team);
  const github = loadKey(userId, 'github');
  const claude = loadKey(userId, 'claude-cloud');
  if (missing.length || !github || (team.includes('anthropic') && !claude)) {
    throw new HttpError(409, `Per lavorare nel cloud collega ${missing.join(' e ') || 'di nuovo GitHub e Claude'} dalle impostazioni.`);
  }
  return { github, ...(claude && { claude: parseClaudeTask(claude) }) };
}

/** Un punto del progetto su GitHub. */
interface Point {
  branch: string;
  sha: string;
}

export interface Cloud {
  /** Fa lavorare un agente nel cloud. Prende il posto degli agenti sul computer. */
  run: (provider: Provider, call: StageCall) => Promise<void>;
  /** Raccoglie il lavoro su un ramo solo e toglie quelli di passaggio. */
  finish: () => Promise<void>;
}

const WRITES = new Set<CodeStep['kind'] | undefined>([undefined, 'work', 'join', 'fix']);
/** L'avvio di Claude accetta al massimo 65.536 caratteri. */
const MAX_PROMPT: Record<Provider, number> = { anthropic: 48_000, openai: 120_000 };

/** I lavori precedenti, per chi non li ricorda: interi, dal più recente, finché ci stanno. */
export function inShort(tasks: CodeTask[], room = 48_000): string {
  const kept: string[] = [];
  for (const t of tasks.toReversed()) {
    const text = `Richiesta: ${t.prompt}\nRisposta: ${finalText(t)}`;
    if (text.length > room && kept.length) break;
    kept.unshift(clip(text, room));
    room -= text.length;
  }
  return kept.join('\n\n');
}

/** L'ultima cosa scritta: è la risposta per l'utente. */
export function finalText(task: CodeTask): string {
  // Il controllo e il piano parlano al collega, non all'utente.
  const answers = new Set((task.steps ?? []).filter((s) => ['work', 'join', 'fix', 'answer'].includes(s.kind)).map((s) => s.id));
  const text = task.items.findLast((i) => i.kind === 'text' && (!i.step || answers.has(i.step)));
  return text?.kind === 'text' ? text.text : '';
}

/**
 * Prepara un lavoro nel cloud. Ogni agente lavora in un ambiente suo e parte da zero: il progetto passa
 * dall'uno all'altro tramite rami di GitHub, e ciò che hanno già detto va riportato nelle istruzioni.
 */
export async function openCloud({
  sessionId,
  config,
  keys,
  signal,
  emit,
  earlier,
}: {
  sessionId: string;
  config: CodeConfig & { cloud: NonNullable<CodeConfig['cloud']> };
  keys: CloudKeys;
  signal: AbortSignal;
  emit: (ev: CodeEvent) => void;
  /** I lavori precedenti della sessione. */
  earlier: CodeTask[];
}): Promise<Cloud> {
  const { github } = keys;
  const repo = config.folder;
  const { base, env } = config.cloud;
  if (!isRepo(repo) || !isBranch(base)) throw new CouncilError({ code: 'bad_request', message: 'Il nome del repository o del ramo contiene caratteri non ammessi.' });

  // Un ramo per sessione, così le richieste successive aggiornano la stessa richiesta di modifica. Se è già stata accettata si riparte.
  let target = '';
  let last: { sha: string } | null = null;
  for (let n = 1; n <= 50; n++) {
    target = `council/${sessionId.slice(0, 8)}${n > 1 ? `-${n}` : ''}`;
    if ((await findPull(github, repo, target))?.state === 'merged') continue;
    last = await branchHead(github, repo, target, signal);
    break;
  }
  const origin = last ?? (await branchHead(github, repo, base, signal));
  if (!origin) throw new CouncilError({ code: 'bad_request', message: `Il ramo “${base}” non esiste più in ${repo}.` });
  const start: Point = { branch: last ? target : base, sha: origin.sha };

  let head = start;
  /** Lavori finiti nello stesso momento di un altro: chi unisce li aggiunge. */
  let loose: Point[] = [];
  // Solo rami nati durante questo lavoro, con lo SHA consegnato.
  const temporary = new Map<string, string>();
  async function checkNew(branch: string, stop: AbortSignal) {
    if (await branchHead(github, repo, branch, stop)) {
      throw new CouncilError({ code: 'bad_request', message: 'Il ramo temporaneo esiste già. Riprova per generarne uno diverso.' });
    }
  }
  const said: Record<Provider, string[]> = { openai: [], anthropic: [] };
  const open = new Set<Provider>();
  const runId = randomUUID();
  let counter = 0;

  const history = inShort(earlier, 16_000);

  async function run(provider: Provider, { prompt, stage, signal: stop, config: { access }, emit: send }: Parameters<Cloud['run']>[1]) {
    const writes = access !== 'read' && WRITES.has(stage);
    const from = head;
    const merging = writes ? loose : [];
    const name = `council-${runId}-${++counter}`;
    const show = (item: CodeItem) => send({ type: 'item', item });
    const instructions = (delivery: string) => {
      const build = (past: string, previous: string[]) =>
        prompts.cloud({ repo, branch: from.branch, merge: merging.map((p) => p.branch), history: past, said: previous, request: prompt, delivery });
      const full = build(history, said[provider]);
      if (full.length <= MAX_PROMPT[provider]) return full;
      const required = build('', []);
      if (required.length > MAX_PROMPT[provider]) {
        throw new CouncilError({ code: 'too_long', provider,
          message: `La richiesta supera lo spazio disponibile per ${AGENT_NAME[provider]} nel cloud. Dividila in due parti o inserisci i dati nel repository.` });
      }
      emit({ type: 'notice', text: 'Cronologia precedente ridotta per inviare la richiesta completa.' });
      return required;
    };

    let text: string;
    let point: Point | null = null;
    open.add(provider);
    if (provider === 'anthropic') {
      const branch = `claude/${name}`;
      const code = `Council: consegna ${randomUUID().slice(0, 8)}`;
      await checkNew(branch, stop);
      const done = await claudeCloud(
        { prompt: instructions(prompts.claudeDelivery(branch, code, writes)), signal: stop, show },
        { task: keys.claude!, github, repo, branch, code },
      );
      temporary.set(branch, done.sha);
      text = done.text;
      show({ id: 'reply', status: 'done', kind: 'text', text });
      if (writes) point = { branch, sha: done.sha };
    } else {
      const branch = `codex/${name}`;
      if (writes) await checkNew(branch, stop);
      const before = writes ? await branchNames(github, repo, stop) : null;
      const reply = await codexCloud({ prompt: instructions(writes ? prompts.codexDelivery(branch) : prompts.CODEX_READ), signal: stop, show }, env);
      const line = /^[ \t*_>`-]*RAMO:[*_` \t]*(.*?)[*_` \t.]*$/im.exec(reply.text);
      text = (line ? reply.text.replace(line[0], '') : reply.text).trim();
      // Prende il posto della versione con la riga per Council.
      show({ id: reply.id, status: 'done', kind: 'text', text });
      if (writes) point = await published(branch, line?.[1] ?? '', before, text, stop);
    }
    open.delete(provider);
    if (text) said[provider].push(clip(text, 6000));
    if (!point) return;
    loose = loose.filter((p) => !merging.includes(p));
    if (head === from) head = point;
    else loose.push(point);
  }

  /** Il ramo pubblicato da Codex. Null se non c'era nulla da cambiare. */
  async function published(expected: string, said: string, before: Set<string> | null, text: string, stop: AbortSignal): Promise<Point | null> {
    const found = await branchHead(github, repo, expected, stop);
    if (found) {
      temporary.set(expected, found.sha);
      return { branch: expected, sha: found.sha };
    }
    if (isBranch(said) && said !== expected) {
      // A volte Codex sceglie il nome da solo. Va bene solo se il ramo prima non c'era: gli altri non sono suoi.
      const own = before && !before.has(said) && (await branchHead(github, repo, said, stop));
      if (own) {
        temporary.set(said, own.sha);
        return { branch: said, sha: own.sha };
      }
      throw new CouncilError({ code: 'bad_request', provider: 'openai',
        message: `Codex ha indicato il ramo “${said}” invece di quello concordato. Controllalo su GitHub. Council lo ha lasciato intatto.` });
    }
    if (/^nessuna modifica/i.test(said)) return null;
    console.error('Codex non ha pubblicato il lavoro:', text.slice(-500));
    throw new CouncilError({
      code: 'bad_request',
      provider: 'openai',
      message: `${AGENT_NAME.openai} ha finito, ma non è riuscito a mettere il lavoro su GitHub. Lo trovi su chatgpt.com/codex: controlla che lì GitHub sia collegato a questo repository.`,
    });
  }

  async function finish() {
    if (signal.aborted && open.has('anthropic')) {
      emit({ type: 'notice', text: 'Claude può continuare nel cloud: per fermarlo apri la sua sessione su claude.ai.' });
    }
    const keep = new Set(loose.map((p) => p.branch));
    if (keep.size) emit({ type: 'notice', text: `Su GitHub resta anche una parte non ancora unita, nel ramo ${[...keep].join(', ')}.` });
    let changed = false;
    if (head !== start) {
      try {
        changed = !!(await compare(github, repo, start.sha, head.sha));
      } catch {
        throw new CouncilError({ code: 'network',
          message: `Consegna incompleta. Verifica su GitHub il ramo ${head.branch} (commit ${head.sha}). Council non ha eliminato i rami di lavoro.` });
      }
    }
    if (changed) {
      let { branch } = head;
      try {
        await moveBranch(github, repo, target, head.sha);
        branch = target;
      } catch (e) {
        // Ad esempio se nel frattempo qualcuno ha aggiunto altro a quel ramo: non si sovrascrive nulla.
        console.error(e);
        keep.add(branch);
        emit({ type: 'notice', text: `Il ramo della sessione non è stato aggiornato. Le modifiche restano su ${branch}.` });
      }
      emit({ type: 'result', result: { branch, url: `https://github.com/${repo}/compare/${base}...${branch}` } });
    }
    await Promise.all([...temporary].map(async ([branch, sha]) => {
      if (keep.has(branch) || branch === base || branch === target) return;
      try {
        const current = await branchHead(github, repo, branch);
        if (current?.sha === sha) await dropBranch(github, repo, branch);
        else if (current) emit({ type: 'notice', text: `Il ramo ${branch} è cambiato e resta su GitHub.` });
      } catch {
        emit({ type: 'notice', text: `Verifica su GitHub se il ramo temporaneo ${branch} è ancora presente.` });
      }
    }));
  }

  return { run, finish };
}
