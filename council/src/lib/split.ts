// Come due modelli si erano divisi un lavoro. Serve solo a mostrare le conversazioni salvate: oggi Claude decide e ChatGPT fa.

import type { Provider } from './types';

export interface Part {
  provider: Provider;
  title: string;
  /** Solo in Code: file o cartelle che questa parte crea o modifica. */
  files?: string[];
}

export interface Split {
  parts: Part[];
  first?: Provider;
  ready?: true;
}

/** Il testo senza il blocco finale, che era scritto per Council e non per chi legge. */
export function withoutSplit(text: string): string {
  const at = text.search(/\n*(?:```\w*\s*)?<divisione>/i);
  return (at < 0 ? text : text.slice(0, at)).trimEnd();
}

export const partsOf = (split: Split, provider: Provider) => split.parts.filter((p) => p.provider === provider);

/** Vero se ognuno dei due aveva qualcosa da fare. */
export const isShared = (split: Split | null | undefined): boolean =>
  !!split && new Set(split.parts.map((p) => p.provider)).size === 2;
