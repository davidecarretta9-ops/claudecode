import { AGENT_NAME, soloConfig, type CodeConfig, type CodeStep } from '@/lib/code';
import { lightEffort } from '@/lib/catalog';
import { parseSplit, withoutSplit, type Split } from '@/lib/split';
import { roughTokens, type Behind } from '@/lib/tokens';
import type { AppError, Provider, Usage } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import * as prompts from './code-prompts';
import { inside, recordStep } from './code-step';
import { CouncilError, NEEDS_USER, toAppError } from './errors';
import { follow } from './follow';

interface Deps {
  config: CodeConfig;
  /** La richiesta dell'utente, con l'elenco degli allegati. */
  request: string;
  signal: AbortSignal;
  /** Chi oggi ha lavorato meno, se c'è differenza. */
  behind?: Behind | null;
  run: (call: StageCall) => ReturnType<Agent>;
  emit: StageCall['emit'];
  ask: StageCall['ask'];
}

export interface Brief {
  /** Ciò su cui i due devono essere d'accordo. */
  plan: string;
  /** Chi l'ha scritto. Manca se la preparazione non è riuscita. */
  by?: Provider;
  /** Chi fa cosa, se si è capito. */
  split?: Split;
  usage?: Usage;
  cost: number;
}

/**
 * Prima del lavoro in due: chi coordina guarda il progetto senza modificarlo e decide chi fa cosa.
 * La richiesta non si tocca: chi lavora la riceve com'è. Se non riesce per un problema passeggero lavora uno solo.
 */
export async function prepareBrief({ config, request, signal, behind, run, emit, ask }: Deps): Promise<Brief> {
  // Nel cloud Claude ha un numero massimo di avvii all'ora: se c'è, il prompt lo prepara Codex.
  const provider = config.cloud ? 'openai' : config.provider;
  const solo = soloConfig({ ...config, access: 'read' }, provider);
  const effort = lightEffort(solo.effort, 'medium');
  const prompt = prompts.brief(request, config, provider, behind);
  const step: CodeStep = { id: 'brief', kind: 'brief', provider, model: solo.model, effort, status: 'running', talk: roughTokens(prompt.length - request.length), startedAt: Date.now() };
  const counted = follow((now) => !signal.aborted && emit({ type: 'step', step: { ...step, usage: now } }));
  const finish = (status: CodeStep['status'], split?: Split) =>
    emit({ type: 'step', step: { ...step, usage: counted.usage, status, ms: Date.now() - step.startedAt, ...(split && { split }) } });
  let usage: Usage | undefined;
  let cost = 0;
  const record = recordStep(step.id, signal, emit, (u, price) => {
    usage = u;
    counted.usage = u;
    cost = price;
    emit({ type: 'usage', usage: u, cost: price });
  });

  const withoutBrief = (reason: string) => {
    finish('error');
    emit({ type: 'notice', text: `${reason} Il lavoro non è stato diviso: se ne occupa uno solo.` });
    return { plan: '', usage, cost };
  };

  emit({ type: 'step', step });
  try {
    await run({ config: { ...solo, effort }, prompt, stage: 'brief', signal, ask, emit: record.emit, onUsage: counted.set });
    signal.throwIfAborted();
    const last = record.result();
    const split = (last && inside(config.folder, parseSplit(last.text))) || undefined;
    if (!last?.text.trim()) return withoutBrief(`${AGENT_NAME[provider]} ha finito senza scrivere nulla.`);
    const plan = withoutSplit(last.text).trim();
    const said = plan || (split?.parts[0] ? `Se ne occupa ${AGENT_NAME[split.parts[0].provider]}: è un lavoro solo.` : 'Nessuna divisione: è un lavoro solo.');
    if (said !== last.text) emit({ type: 'item', item: { ...last, status: 'done', text: said } });
    finish('done', split);
    return { plan, by: provider, split, usage, cost };
  } catch (e) {
    const error: AppError = signal.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
    // Con un agente che non parte ('internal') fallirebbe subito anche il lavoro.
    if (error.code !== 'stopped' && error.code !== 'internal' && !NEEDS_USER.has(error.code)) return withoutBrief(error.message);
    finish('error');
    throw new CouncilError(error);
  }
}
