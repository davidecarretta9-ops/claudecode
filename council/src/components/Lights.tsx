'use client';

import { useEffect } from 'react';
import { lookVars, type Look } from '@/lib/look';

export type Mood = 'door' | 'idle' | 'live' | 'calm';

/** Lo sfondo: una luce per ciascun modello. Aspetto e movimento sono in globals.css. */
export function Lights({ mood, still }: { mood: Mood; still?: boolean }) {
  return (
    <div className="lights" data-mood={mood} data-still={still || undefined} aria-hidden>
      <div className="deep">
        <i />
      </div>
      <div className="gpt">
        <i />
      </div>
      <div className="claude">
        <i />
      </div>
      {mood === 'door' && (
        <>
          <div className="half gpt" />
          <div className="half claude" />
        </>
      )}
    </div>
  );
}

/** Applica a tutta la pagina i colori scelti. È già nell'HTML del server, quindi non si vede il cambio al caricamento. */
export function LookStyle({ look, scene }: { look: Look; scene: string }) {
  const vars = lookVars(look, scene);
  const ink = vars['--color-ink'];
  useEffect(() => {
    // La barra del browser su telefono.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ink);
  }, [ink]);
  return (
    <style>{`:root{${Object.entries(vars)
      .map(([k, v]) => `${k}:${v}`)
      .join(';')}}`}</style>
  );
}
