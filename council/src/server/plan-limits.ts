import type { SDKControlGetUsageResponse } from '@anthropic-ai/claude-agent-sdk';
import { PROVIDERS } from '@/lib/catalog';
import { compareLimits, limitOf, type PlanUse, type PlanUses, type Reading } from '@/lib/limits';
import type { Provider } from '@/lib/types';
import { agentHome } from './agent-env';
import { getPlanUse, savePlanUse } from './db';
import { claudePlanOptions, codexRequest, setting, without } from './plan-programs';

// Quanto è stato usato degli abbonamenti. Lo dicono i programmi ufficiali, senza interpellare i modelli:
// leggerlo non consuma nulla.

const TIMEOUT = 20_000;

type Limits = NonNullable<SDKControlGetUsageResponse['rate_limits']>;

export function claudeLimits(l: Limits): Reading[] {
  const read = (w: Limits['five_hour'], name: Pick<Reading, 'id' | 'label'>): Reading[] => {
    const used = w?.utilization_precise ?? w?.utilization;
    if (!w || typeof used !== 'number') return [];
    return [{ ...name, used, resetsAt: w.resets_at ? Date.parse(w.resets_at) || null : null }];
  };
  const week = (model: string) => ({ id: `week:${model}`, label: `Settimana, solo ${model}` });
  const models = l.model_scoped ?? [];
  return [
    ...read(l.five_hour, limitOf(300, '')),
    ...read(l.seven_day, limitOf(10_080, '')),
    ...models.flatMap((m) => read(m, week(m.display_name))),
    ...(models.length ? [] : [...read(l.seven_day_opus, week('Opus')), ...read(l.seven_day_sonnet, week('Sonnet'))]),
  ];
}

interface CodexWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}
export interface CodexLimits {
  rateLimits?: { primary: CodexWindow | null; secondary: CodexWindow | null } | null;
}

export const codexLimits = ({ rateLimits: l }: CodexLimits): Reading[] =>
  [l?.primary, l?.secondary].flatMap((w, i) =>
    w ? [{ ...limitOf(w.windowDurationMins, `limite-${i}`), used: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null }] : [],
  );

const READ: Record<Provider, (signal: AbortSignal) => Promise<Reading[]>> = {
  async anthropic(signal) {
    const { query } = await import(/* turbopackIgnore: true */ '@anthropic-ai/claude-agent-sdk');
    const abort = new AbortController();
    const stop = () => abort.abort();
    signal.addEventListener('abort', stop, { once: true });
    // Una sessione senza messaggi: serve solo a fare la domanda al programma.
    const silent = async function* () {
      await new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
    };
    try {
      const session = query({
        prompt: silent(),
        options: {
          ...claudePlanOptions(),
          cwd: agentHome('chat'),
          abortController: abort,
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          skills: [],
          persistSession: false,
        },
      });
      const stopped = new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('tempo scaduto')), { once: true }));
      stopped.catch(() => {});
      // L'unico modo offerto dalla libreria. Se un giorno cambia, resta il contatore dei token.
      const res = await Promise.race([session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), stopped]);
      if (!res.rate_limits) throw new Error('limiti non disponibili con questo accesso');
      return claudeLimits(res.rate_limits);
    } finally {
      signal.removeEventListener('abort', stop);
      abort.abort();
    }
  },
  async openai(signal) {
    const args = [...setting('analytics.enabled', false), ...without('apps', 'plugins', 'memories')];
    return codexLimits(await codexRequest<CodexLimits>(args, 'account/rateLimits/read', { excludeResetCreditDetails: true }, agentHome('chat'), signal));
  },
};

// ---------- Quando leggere ----------

const WORKING = 45_000;
const IDLE = 5 * 60_000;
/** I consumi compaiono dopo qualche secondo. Se nel frattempo inizia un altro passaggio, il lavoro è lo stesso. */
const SETTLE = 5_000;

interface Watch {
  busy: number;
  /** L'ultima lettura è di questo lavoro: la prossima dice quanto ha usato. */
  ours: boolean;
  tried: number;
  queue: Promise<void>;
  waiting: number;
  ending?: NodeJS.Timeout;
  failed: boolean;
}
const g = globalThis as unknown as { __councilLimits?: Record<Provider, Watch> };
const fresh = (): Watch => ({ busy: 0, ours: false, tried: 0, queue: Promise.resolve(), waiting: 0, failed: false });
const watches = (g.__councilLimits ??= { openai: fresh(), anthropic: fresh() });

/** Le letture vanno in fila: ognuna si confronta con la precedente. */
function read(p: Provider): Promise<void> {
  const w = watches[p];
  w.waiting++;
  w.tried = Date.now();
  w.queue = w.queue.then(async () => {
    try {
      const now = await READ[p](AbortSignal.timeout(TIMEOUT));
      savePlanUse(p, { at: Date.now(), limits: compareLimits(getPlanUse(p)?.limits ?? [], now, w.ours) });
      w.ours = w.busy > 0 || !!w.ending;
      w.failed = false;
    } catch (e) {
      if (!w.failed) console.error(`Limiti di ${p}:`, e instanceof Error ? e.message : e);
      w.failed = true;
      w.ours &&= w.busy > 0 || !!w.ending;
    } finally {
      w.waiting--;
    }
  });
  return w.queue;
}

/** Un modello inizia a lavorare con l'abbonamento. Restituisce la funzione da chiamare alla fine. */
export function planWork(p: Provider): () => void {
  const w = watches[p];
  w.busy++;
  if (w.ending) {
    clearTimeout(w.ending);
    w.ending = undefined;
  } else if (w.busy === 1) void read(p);
  return () => {
    if (--w.busy > 0) return;
    w.ending = setTimeout(() => {
      w.ending = undefined;
      void read(p);
    }, SETTLE);
    w.ending.unref();
  };
}

/** Ciò che si sa adesso. Se è vecchio, intanto chiede una lettura nuova. */
export function planUses(): PlanUses {
  const uses = PROVIDERS.map((p): [Provider, PlanUse] => {
    const w = watches[p];
    if (!w.waiting && !w.ending && Date.now() - w.tried > (w.busy ? WORKING : IDLE)) void read(p);
    const saved = getPlanUse(p);
    // Un limite già azzerato non dice più nulla.
    const limits = (saved?.limits ?? []).filter((l) => l.resetsAt === null || l.resetsAt > Date.now());
    return [p, { at: saved?.at ?? null, limits, failed: w.failed }];
  });
  return Object.fromEntries(uses) as PlanUses;
}
