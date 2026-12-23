import { AGENT_NAME, soloConfig, type CodeConfig, type CodeStep } from '@/lib/code';
import { lightEffort } from '@/lib/catalog';
import { parseSplit, withoutSplit, type Split } from '@/lib/split';
import type { Behind } from '@/lib/tokens';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import * as prompts from './code-prompts';
import { inside, recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';

interface Deps {
  config: CodeConfig;
  /** La richiesta dell'utente, con l'elenco degli allegati. */
  request: string;
  signal: AbortSignal;
  /** I lavori precedenti in breve, se chi prepara il prompt non li ricorda più. */
  history?: string;
  /** Chi oggi ha lavorato meno, se c'è differenza. */
  behind?: Behind | null;
  run: (call: StageCall) => ReturnType<Agent>;
  emit: StageCall['emit'];
  ask: StageCall['ask'];
}

export interface Brief {
  /** La richiesta da dare a chi lavora: il prompt preparato, con le parole dell'utente. */
  prompt: string;
  /** Chi l'ha scritto, e quindi lo conosce già. Manca se la preparazione non è riuscita. */
  by?: Provider;
  /** Come si dividono il lavoro, se sono in due e si è capito. */
  split?: Split;
  usage?: Usage;
  cost: number;
}

/**
 * Prima del lavoro: chi lavora (o coordina) guarda il progetto senza modificarlo e trasforma
 * la richiesta in un prompt completo. Se sono in due decide anche chi fa cosa. Usa la sua memoria, quindi capisce anche "fai lo stesso con l'altra".
 * Se non riesce per un problema passeggero si lavora con la richiesta originale.
 */
export async function prepareBrief({ config, request, history, signal, behind, run, emit, ask }: Deps): Promise<Brief> {
  // Nel cloud Claude ha un numero massimo di avvii all'ora: se c'è, il prompt lo prepara Codex.
  const provider = config.cloud && config.partner ? 'openai' : config.provider;
  const solo = soloConfig({ ...config, access: 'read' }, provider);
  const effort = lightEffort(solo.effort, 'medium');
  const step: CodeStep = { id: 'brief', kind: 'brief', provider, model: solo.model, effort, status: 'running', startedAt: Date.now() };
  const finish = (status: CodeStep['status'], split?: Split) =>
    emit({ type: 'step', step: { ...step, status, ms: Date.now() - step.startedAt, ...(split && { split }) } });
  let usage: Usage | undefined;
  let cost = 0;
  const record = recordStep(step.id, signal, emit, (u, price) => {
    usage = u;
    cost = price;
    emit({ type: 'usage', usage: u, cost: price });
  });

  const withoutBrief = (reason: string) => {
    finish('error');
    emit({ type: 'notice', text: `${reason} Il prompt non è stato preparato: si lavora con la tua richiesta così com’è.` });
    return { prompt: request, usage, cost };
  };

  emit({ type: 'step', step });
  try {
    await run({ config: { ...solo, effort }, prompt: prompts.brief(request, config, provider, behind, history), stage: 'brief', signal, ask, emit: record.emit });
    signal.throwIfAborted();
    const last = record.result();
    const split = (config.partner && last && inside(config.folder, parseSplit(last.text))) || undefined;
    const brief = last && withoutSplit(last.text).trim();
    if (!brief) return withoutBrief(`${AGENT_NAME[provider]} ha finito senza scrivere nulla.`);
    if (brief !== last.text) emit({ type: 'item', item: { ...last, status: 'done', text: brief } });
    finish('done', split);
    return { prompt: prompts.withBrief(request, brief), by: provider, split, usage, cost };
  } catch (e) {
    const error: AppError = signal.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
    // Con un agente che non parte ('internal') fallirebbe subito anche il lavoro.
    if (error.code !== 'stopped' && error.code !== 'internal' && !NEEDS_USER.has(error.code)) return withoutBrief(error.message);
    finish('error');
    throw new CouncilError(error);
  }
}
