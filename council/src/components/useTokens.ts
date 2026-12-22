import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { TokenReport } from '@/lib/tokens';

const BUSY = 1000;
const IDLE = 4000;

/**
 * Token usati, aggiornati mentre i modelli lavorano. `ref` è la conversazione aperta.
 * Sono richieste brevi e non una connessione aperta: il browser ne permette poche, e servono a chat e lavori in corso.
 */
export function useTokens(ref: string | null, active: boolean): TokenReport | null {
  const [report, setReport] = useState<TokenReport | null>(null);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = true;
    let last = '';
    const check = async () => {
      clearTimeout(timer);
      let busy = false;
      try {
        const next = await api.tokens(ref);
        if (!current) return;
        busy = next.working.openai + next.working.anthropic > 0;
        const text = JSON.stringify(next);
        if (text !== last) setReport(next);
        last = text;
      } catch {
        // Il server non risponde: si riprova al prossimo giro.
      }
      clearTimeout(timer);
      if (current && !document.hidden) timer = setTimeout(check, busy ? BUSY : IDLE);
    };
    const wake = () => {
      if (!document.hidden) void check();
    };
    void check();
    document.addEventListener('visibilitychange', wake);
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [ref, active]);
  return active ? report : null;
}
