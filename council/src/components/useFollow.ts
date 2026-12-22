import { useCallback, useLayoutEffect, useRef, type UIEvent } from 'react';

/**
 * Scorrimento di una conversazione: segue le novità finché l'utente non torna indietro a leggere,
 * e lascia in fondo lo spazio del campo di testo, che galleggia sul contenuto.
 *
 * `id` è la conversazione aperta, `count` quante righe ha, `ready` se è già caricata.
 */
export function useFollow(id: string | null, count: number | undefined, ready: boolean) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastTop = useRef(0);

  useLayoutEffect(() => {
    stick.current = true;
  }, [id, count]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !id) return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    // `border-box`: conta anche il margine in fondo, che segue l'altezza del campo di testo.
    observer.observe(el.firstElementChild!, { box: 'border-box' });
    return () => observer.disconnect();
  }, [id, ready]);

  const dock = useCallback((el: HTMLDivElement) => {
    const observer = new ResizeObserver(() => scroller.current?.style.setProperty('--dock', `${el.offsetHeight}px`));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    // Smette di seguire solo se è l'utente a tornare indietro, non se il testo si allunga.
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stick.current = true;
    else if (el.scrollTop < lastTop.current) stick.current = false;
    lastTop.current = el.scrollTop;
  }, []);

  /** Chi apre un riquadro vuole leggere lì: la pagina smette di inseguire il fondo. */
  const stopFollowing = useCallback(() => {
    stick.current = false;
  }, []);

  return { scroller, dock, onScroll, stopFollowing };
}
