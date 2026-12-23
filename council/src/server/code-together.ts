import { AGENT_NAME, soloConfig, type CodeConfig, type CodeStep } from '@/lib/code';
import { BRAIN, HAND, lightEffort } from '@/lib/catalog';
import { addUsage, NO_USE, roughTokens } from '@/lib/tokens';
import type { AppError, Provider } from '@/lib/types';
import type { Agent, StageCall } from './code-agents';
import * as prompts from './code-prompts';
import { recordStep } from './code-step';
import { CouncilError, toAppError } from './errors';
import { follow } from './follow';

interface Deps {
  config: CodeConfig;
  /** Le parole dell'utente, con l'elenco degli allegati. */
  request: string;
  /** Falso se non c'è nulla da decidere: Claude non viene chiamato. */
  guide: boolean;
  signal: AbortSignal;
  /** Avvia l'agente giusto, con la sua chiave e la sua memoria. */
  run: (provider: Provider, call: StageCall) => ReturnType<Agent>;
  emit: StageCall['emit'];
  ask: StageCall['ask'];
}

/**
 * Claude Agent e Codex insieme: Claude guarda poco e dice in poche righe come procedere, Codex fa tutto il lavoro.
 * Se Claude non risponde Codex lavora da solo; se Codex non ce la fa continua Claude.
 */
export async function workTogether({ config, request, guide, signal, run, emit, ask }: Deps): Promise<void> {
  const readOnly = config.access === 'read';
  let usage = NO_USE;
  let cost = 0;
  let counter = 0;
  let lastError: AppError | undefined;

  /** Un intervento. Restituisce null se l'agente non ce l'ha fatta. */
  async function act(kind: CodeStep['kind'], provider: Provider, prompt: string): Promise<string | null> {
    const id = `p${++counter}`;
    const thinks = kind === 'brief';
    const solo = soloConfig(config, provider);
    const effort = thinks ? lightEffort(solo.effort) : solo.effort;
    const step: CodeStep = { id, kind, provider, model: solo.model, effort, status: 'running', talk: roughTokens(prompt.length - request.length), startedAt: Date.now() };
    const counted = follow((now) => !signal.aborted && emit({ type: 'step', step: { ...step, usage: now } }));
    const finish = (status: CodeStep['status']) => emit({ type: 'step', step: { ...step, usage: counted.usage, status, ms: Date.now() - step.startedAt } });
    emit({ type: 'step', step });

    const record = recordStep(id, signal, emit, (more, price) => {
      counted.usage = more;
      usage = addUsage(usage, more);
      cost += price;
      emit({ type: 'usage', usage, cost });
    });
    try {
      signal.throwIfAborted();
      await run(provider, {
        config: { ...solo, effort, access: thinks ? 'read' : config.access },
        prompt,
        stage: kind,
        signal,
        ...(thinks && { fresh: true }),
        ask: (question) => ask({ ...question, by: provider }),
        emit: record.emit,
        onUsage: counted.set,
      });
      signal.throwIfAborted();
      const text = record.result()?.text.trim();
      if (!text) throw new CouncilError({ code: 'internal', provider, message: `${AGENT_NAME[provider]} ha finito senza scrivere nulla.` });
      finish('done');
      return text;
    } catch (e) {
      lastError = signal.aborted ? { code: 'stopped', message: 'Intervento interrotto.' } : toAppError(e, provider);
      finish('error');
      if (lastError.code === 'stopped') throw new CouncilError(lastError);
      return null;
    }
  }

  /** Codex non può chiedere permessi mentre lavora: se l'utente vuole essere interpellato, si chiede prima per tutto il lavoro. */
  async function mayWrite(): Promise<boolean> {
    if (config.access !== 'ask') return true;
    const { allow } = await ask({
      by: HAND,
      title: 'Posso fare questo lavoro senza chiederti il permesso a ogni passaggio? Lavoro solo in questa cartella e senza internet.',
      detail: request,
    });
    signal.throwIfAborted();
    return allow;
  }

  const note = guide ? await act('brief', BRAIN, prompts.guide(request)) : null;
  if (guide && !note) emit({ type: 'notice', text: `${lastError!.message} ${AGENT_NAME[HAND]} lavora senza le indicazioni di ${AGENT_NAME[BRAIN]}.` });

  const kind = readOnly ? 'answer' : 'work';
  const prompt = note ? prompts.guided(request, note) : request;
  if (!(await mayWrite())) {
    emit({ type: 'notice', text: `${AGENT_NAME[HAND]} non ha il permesso di modificare i file: fa tutto ${AGENT_NAME[BRAIN]}.` });
    if (await act(kind, BRAIN, prompt)) return;
    throw new CouncilError(lastError!);
  }
  if (await act(kind, HAND, prompt)) return;
  emit({ type: 'notice', text: `${lastError!.message} Continua ${AGENT_NAME[BRAIN]}.` });
  // Codex può aver già modificato qualcosa.
  const left = readOnly ? prompt : `${prompt}\n\n(${AGENT_NAME[HAND]} aveva cominciato questo lavoro ma si è fermato: guarda nei file cosa c’è già.)`;
  if (!(await act(kind, BRAIN, left))) throw new CouncilError(lastError!);
}
