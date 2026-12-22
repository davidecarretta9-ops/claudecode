'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, errorText } from '@/lib/api';

/** Un'informazione del server mostrata in più punti della pagina: chi la cambia avvisa gli altri. */
export function shared<T>(load: () => Promise<T>) {
  let known: T | null = null;
  const listeners = new Set<(v: T) => void>();
  const publish = (value: T) => {
    known = value;
    listeners.forEach((l) => l(value));
  };

  /** `value` è null finché non si sa. Gli accessi si fanno nel terminale: tornando sulla pagina si ricontrolla. */
  function use(active = true) {
    const [value, setValue] = useState(known);
    const [error, setError] = useState<ApiError | null>(null);
    const refresh = useCallback(
      () =>
        load().then(
          (v) => {
            setError(null);
            publish(v);
          },
          (e) => setError(e instanceof ApiError ? e : new ApiError(0, errorText(e))),
        ),
      [],
    );
    useEffect(() => {
      if (!active) return;
      listeners.add(setValue);
      void refresh();
      window.addEventListener('focus', refresh);
      return () => {
        listeners.delete(setValue);
        window.removeEventListener('focus', refresh);
      };
    }, [active, refresh]);
    return { value, error, refresh };
  }
  return { publish, use };
}
