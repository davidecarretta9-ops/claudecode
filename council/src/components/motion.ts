import { Component, type ReactNode, type RefObject } from 'react';

// Quando la pagina cambia disposizione, gli elementi saltano subito al posto nuovo e poi si
// anima solo lo spostamento, con `transform`. Il browser non deve ricalcolare la pagina a ogni fotogramma.

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

export function glide(el: Element, axis: 'X' | 'Y', distance: number) {
  if (Math.abs(distance) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const limit = window.innerHeight;
  const from = Math.max(-limit, Math.min(limit, distance));
  el.animate([{ transform: `translate${axis}(${from}px)` }, { transform: 'none' }], { duration: 560, easing: EASE });
}

interface FlowProps {
  /** Quando cambia, la disposizione è cambiata. */
  watch: unknown;
  /** Un elemento dentro l'area che scorre. */
  root: RefObject<HTMLElement | null>;
  /** Se si era in fondo alla pagina, ci si resta. */
  pin: boolean;
  children: ReactNode;
}
interface Snapshot {
  tops: Map<Element, number>;
  atEnd: boolean;
}

/**
 * Accompagna i blocchi `data-flow` nella posizione nuova.
 * È una classe perché solo `getSnapshotBeforeUpdate` permette di misurare la pagina un attimo prima che cambi.
 */
export class Flow extends Component<FlowProps> {
  private scroller() {
    return this.props.root.current?.closest('[data-scroller]') ?? null;
  }

  getSnapshotBeforeUpdate(prev: FlowProps): Snapshot | null {
    const el = prev.watch === this.props.watch ? null : this.scroller();
    if (!el) return null;
    const blocks = [...el.querySelectorAll('[data-flow]')];
    return {
      tops: new Map(blocks.map((b) => [b, b.getBoundingClientRect().top])),
      atEnd: el.scrollHeight - el.scrollTop - el.clientHeight < 80,
    };
  }

  componentDidUpdate(_prev: FlowProps, _state: unknown, snap: Snapshot | null) {
    const el = snap && this.scroller();
    if (!el) return;
    if (this.props.pin && snap.atEnd) el.scrollTop = el.scrollHeight;
    // Prima tutte le misure, poi le animazioni: alternarle costringerebbe a ricalcolare ogni volta.
    const moves = [...snap.tops].map(([b, top]) => [b, top - b.getBoundingClientRect().top] as const);
    for (const [b, d] of moves) glide(b, 'Y', d);
  }

  render() {
    return this.props.children;
  }
}
