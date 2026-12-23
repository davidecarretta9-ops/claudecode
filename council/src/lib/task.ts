import { PROVIDER_NAME } from './catalog';
import type { Behind } from './tokens';
import type { Provider, Turn, Writer } from './types';

interface Kind {
  provider: Provider;
  reason: string;
  pattern: RegExp;
}

/**
 * Scelta automatica di chi scrive la risposta finale: chi oggi ha usato meno token.
 * Se sono pari decide l'argomento. È una regola semplice basata sulle parole della domanda: per cambiarla basta
 * modificare questa tabella.
 */
const KINDS: Kind[] = [
  {
    provider: 'anthropic',
    reason: 'domanda di programmazione',
    pattern:
      /```|\b(codice|code|bug|debug|refactor\w*|funzione|classe|api|endpoint|backend|frontend|database|sql|query|script|typescript|javascript|python|java|rust|golang|react|docker|kubernetes|deploy|test|architettura|software|algoritmo)\b/gi,
  },
  {
    provider: 'openai',
    reason: 'domanda di calcolo o analisi dei dati',
    pattern:
      /\b(calcol\w+|dimostra\w*|teorema|equazion\w+|integrale|derivata|probabilit\w*|statistic\w+|matematic\w+|fisica|percentual\w+|media|varianza|regressione|dati|dataset|previsione|ottimizza\w*|logic\w+|finanziari\w+|budget)\b/gi,
  },
  {
    provider: 'anthropic',
    reason: 'domanda di scrittura',
    pattern:
      /\b(scriv\w+|riscriv\w+|testo|email|articolo|saggio|tono|stile|tradu\w+|lettera|relazione|discorso|racconto|bozza)\b/gi,
  },
  {
    provider: 'openai',
    reason: 'domanda di strategia o pianificazione',
    pattern:
      /\b(strategi\w+|piano|pianific\w+|mercato|business|concorren\w+|startup|roadmap|priorit\w*|decision\w+|investiment\w+|rischi\w*)\b/gi,
  },
];

export function chooseWriter(choice: Writer, question: string, behind?: Behind | null): NonNullable<Turn['writer']> {
  if (choice !== 'auto') return { provider: choice, reason: 'scelto da te' };
  if (behind) return { provider: behind.provider, reason: 'oggi ha lavorato meno' };

  let best: { kind: Kind; score: number } | null = null;
  for (const kind of KINDS) {
    const score = question.match(kind.pattern)?.length ?? 0;
    if (score > 0 && (!best || score > best.score)) best = { kind, score };
  }
  return best
    ? { provider: best.kind.provider, reason: best.kind.reason }
    : { provider: 'anthropic', reason: `domanda generica, ${PROVIDER_NAME.anthropic} è la scelta predefinita` };
}
