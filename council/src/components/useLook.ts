import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '@/lib/api';
import type { Look } from '@/lib/look';
import type { User } from '@/lib/types';

/** L'aspetto cambia subito; il salvataggio aspetta che l'utente smetta di provare colori. */
export function useLook(user: User, onUser: (u: User) => void) {
  const [error, setError] = useState('');
  const waiting = useRef<{ look: Look; timer: number } | null>(null);

  const save = useCallback(async () => {
    const w = waiting.current;
    if (!w) return;
    clearTimeout(w.timer);
    waiting.current = null;
    try {
      await api.updateMe({ look: w.look });
      setError('');
    } catch (e) {
      setError(`Aspetto non salvato. ${errorText(e)}`);
    }
  }, []);

  useEffect(() => {
    // Se si chiude o ricarica la pagina subito dopo una scelta, non va persa.
    const flush = () => void save();
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [save]);

  function change(look: Look) {
    onUser({ ...user, look });
    clearTimeout(waiting.current?.timer);
    waiting.current = { look, timer: window.setTimeout(save, 350) };
  }
  return { change, error };
}
