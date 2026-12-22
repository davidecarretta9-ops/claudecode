import { AGENT_NAME, soloConfig, type CodeConfig, type CodeStep } from '@/lib/code';
import type { AppError, CodeEffort, Usage } from '@/lib/types';
import type { Agent, AgentCall } from './code-agents';
import * as prompts from './code-prompts';
import { recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';

/** Preparare il prompt è un compito breve: oltre "Alto" si spenderebbe per il lavoro vero, che deve ancora cominciare. */
const effortFor = (e: CodeEffort): CodeEffort => (e === 'low' || e === 'medium' ? e : 'high');

interface Deps {
  config: CodeConfig;
  /** La richiesta dell'utente, con l'elenco degli allegati. */
  request: string;
  signal: AbortSignal;
  run: (call: Omit<AgentCall, 'apiKey' | 'memory' | 'remember'>) => ReturnType<Agent>;
  emit: AgentCall['emit'];
  ask: AgentCall['ask'];
}

/**
 * Prima del lavoro: chi lavora (o coordina) guarda il progetto senza modificarlo e trasforma
 * la richiesta in un prompt completo. Usa la sua memoria, quindi capisce anche "fai lo stesso con l'altra".
 * Se non riesce per un problema passeggero si lavora con la richiesta originale.
 */
export async function prepareBrief({ config, request, signal, run, emit, ask }: Deps): Promise<{ prompt: string; usage?: Usage; cost: number }> {
  // Nel cloud Claude ha un numero massimo di avvii all'ora: se c'è, il prompt lo prepara Codex.
  const provider = config.cloud && config.partner ? 'openai' : config.provider;
  const solo = soloConfig({ ...config, access: 'read' }, provider);
  const effort = effortFor(solo.effort);
  const step: CodeStep = { id: 'brief', kind: 'brief', provider, model: solo.model, effort, status: 'running', startedAt: Date.now() };
  const finish = (status: CodeStep['status']) => emit({ type: 'step', step: { ...step, status, ms: Date.now() - step.startedAt } });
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
    await run({ config: { ...solo, effort }, prompt: prompts.brief(request, config), stage: 'brief', signal, ask, emit: record.emit });
    signal.throwIfAborted();
    const brief = record.result()?.text.trim();
    if (!brief) return withoutBrief(`${AGENT_NAME[provider]} ha finito senza scrivere nulla.`);
    finish('done');
    return { prompt: prompts.withBrief(request, brief), usage, cost };
  } catch (e) {
    const error: AppError = signal.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
    // Con un agente che non parte ('internal') fallirebbe subito anche il lavoro.
    if (error.code !== 'stopped' && error.code !== 'internal' && !NEEDS_USER.has(error.code)) return withoutBrief(error.message);
    finish('error');
    throw new CouncilError(error);
  }
}
