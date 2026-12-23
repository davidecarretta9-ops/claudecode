import type { Usage } from '@/lib/types';

const EVERY = 400;

/** Tiene l'ultimo conteggio di un intervento e avvisa ogni tanto, per mostrarlo mentre sale. */
export function follow(show: (usage: Usage) => void) {
  let at = 0;
  const f = {
    usage: undefined as Usage | undefined,
    set: (usage: Usage) => {
      f.usage = usage;
      if (Date.now() - at < EVERY) return;
      at = Date.now();
      show(usage);
    },
  };
  return f;
}
