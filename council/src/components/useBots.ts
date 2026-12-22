'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import type { BotEntry, BotSummary } from '@/lib/bots';

type Thread = { bot: BotSummary; entries: BotEntry[] };

const notifiable = () => typeof Notification !== 'undefined' && Notification.permission === 'granted';

/**
 * I bot lavorano anche quando nessuno guarda: la pagina chiede al server le novità a intervalli,
 * più spesso mentre un bot è al lavoro. Niente connessioni sempre aperte: il browser ne concede
 * poche per sito, e con più schede l'app si bloccherebbe.
 */
export function useBots(initial: BotSummary[], activeId: string | null, onOpen: (id: string) => void) {
  const [bots, setBots] = useState(initial);
  const [threads, setThreads] = useState<Record<string, BotEntry[]>>({});
  const seen = useRef(new Map(initial.map((b) => [b.id, b.last?.id])));
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  /** Sale a ogni azione: una lettura partita prima è vecchia e non deve cancellarne l'effetto. */
  const epoch = useRef(0);

  /** Aggiorna l'elenco e, se la pagina non è in vista, avvisa dei messaggi nuovi. */
  const receive = useCallback((list: BotSummary[]) => {
    for (const b of list) {
      const known = seen.current.get(b.id);
      seen.current.set(b.id, b.last?.id);
      if (!b.unread || !b.last || known === b.last.id || !document.hidden || !notifiable()) continue;
      // `tag`: con più schede aperte la notifica resta una sola.
      const n = new Notification(b.name, { body: b.last.text.replace(/[*_`#>]/g, ''), tag: b.last.id });
      n.onclick = () => {
        window.focus();
        openRef.current(b.id);
        n.close();
      };
    }
  }, []);

  const put = useCallback((bot: BotSummary) => {
    epoch.current++;
    setBots((list) => (list.some((b) => b.id === bot.id) ? list.map((b) => (b.id === bot.id ? bot : b)) : [...list, bot]));
  }, []);

  const apply = useCallback(
    ({ bot, entries }: Thread) => {
      receive([bot]);
      put(bot);
      setThreads((all) => ({ ...all, [bot.id]: entries }));
    },
    [put, receive],
  );

  /** Legge la chat aperta; se la pagina è in vista, i messaggi risultano letti. */
  const load = useCallback(
    async (id: string) => {
      const start = epoch.current;
      const thread = await api.bot(id);
      const fresh = thread.bot.unread && !document.hidden ? await api.botAction(id, 'read') : thread;
      if (epoch.current === start) apply(fresh);
    },
    [apply],
  );

  const working = bots.some((b) => b.doing);
  const any = bots.length > 0;
  useEffect(() => {
    if (!any) return;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    let busy = false;
    const loop = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      let wait = 15_000;
      const start = epoch.current;
      try {
        const { bots: list } = await api.bots();
        if (over) return;
        if (epoch.current !== start) throw new Error('superata');
        receive(list);
        setBots(list);
        if (activeId && list.some((b) => b.id === activeId)) await load(activeId);
        if (list.some((b) => b.doing)) wait = 1_200;
      } catch {
        // Server spento, rete assente o risposta superata: si riprova al prossimo giro.
        if (epoch.current !== start) wait = 700;
      }
      busy = false;
      if (!over) timer = setTimeout(loop, document.hidden ? 30_000 : wait);
    };
    const onVisible = () => !document.hidden && void loop();
    timer = setTimeout(loop, working ? 700 : 15_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      over = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [any, working, activeId, load, receive]);

  const remove = useCallback(async (id: string) => {
    try {
      await api.deleteBot(id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e; // già eliminato altrove
    }
    epoch.current++;
    setBots((list) => list.filter((b) => b.id !== id));
  }, []);

  return { bots, threads, load, apply, put, remove };
}
