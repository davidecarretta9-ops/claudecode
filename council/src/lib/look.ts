// Aspetto scelto dall'utente: ambienti e colori.
// Si salvano i colori come li ha scelti; `readable` li corregge solo quando si mostrano.

export const EYES = ['tondi', 'grandi', 'felici', 'seri', 'occhiali'] as const;
export type Eyes = (typeof EYES)[number];

export const GLOWS = { soft: 0.55, normal: 1, strong: 1.25 } as const;
export type Glow = keyof typeof GLOWS;

export interface Look {
  /** Colore di ciascun modello, "#rrggbb". */
  gpt: string;
  claude: string;
  /** Ambiente: un `id` di SCENES, oppure un colore "#rrggbb" da cui ricavarlo. */
  scene: string;
  /** Ambiente della modalità Code. Null: lo stesso di Chat. */
  codeScene: string | null;
  glow: Glow;
  /** Le luci dello sfondo si muovono. */
  motion: boolean;
}

export const DEFAULT_LOOK: Look = {
  gpt: '#56cdb3',
  claude: '#ee9a73',
  scene: 'luci',
  codeScene: null,
  glow: 'normal',
  motion: true,
};

export const COLORS = [
  { name: 'Acqua', hex: '#56cdb3' },
  { name: 'Arancio', hex: '#ee9a73' },
  { name: 'Azzurro', hex: '#72b8f2' },
  { name: 'Viola', hex: '#b7a1f2' },
  { name: 'Rosa', hex: '#f097c0' },
  { name: 'Rosso', hex: '#f8808f' },
  { name: 'Giallo', hex: '#e3c25a' },
  { name: 'Verde', hex: '#8ccd78' },
];

interface Scene {
  id: string;
  label: string;
  /** Fondo della pagina. */
  ink: string;
  /** Tinta delle lastre di vetro. */
  tone: string;
  /** Luci a sinistra, a destra e in alto. Senza le prime due si usano i colori dei due modelli. */
  left?: string;
  right?: string;
  deep: string;
}

export const SCENES: Scene[] = [
  { id: 'luci', label: 'Due luci', ink: '#0a0c11', tone: '#11151d', deep: '#3e54ac' },
  { id: 'oceano', label: 'Oceano', ink: '#050d17', tone: '#0d1925', left: '#1f8fb5', right: '#3a63c9', deep: '#1d7f8f' },
  { id: 'bosco', label: 'Bosco', ink: '#08100c', tone: '#111b16', left: '#3d8f5c', right: '#8b8a3a', deep: '#2b7470' },
  { id: 'tramonto', label: 'Tramonto', ink: '#120a10', tone: '#1f141b', left: '#c2486f', right: '#c67531', deep: '#7a479f' },
  { id: 'aurora', label: 'Aurora', ink: '#080b14', tone: '#121625', left: '#2fa37c', right: '#8a55c4', deep: '#3b62c2' },
  { id: 'grafite', label: 'Grafite', ink: '#0d0e10', tone: '#17191c', left: '#6b727d', right: '#767069', deep: '#4f565f' },
  { id: 'nero', label: 'Nero', ink: '#000000', tone: '#0d0e10', left: '#000000', right: '#000000', deep: '#000000' },
];

export const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
export const isScene = (v: unknown): v is string => isColor(v) || SCENES.some((s) => s.id === v);

/** Null se qualcosa non è valido: questi valori finiscono negli stili della pagina. */
export function parseLook(raw: unknown): Look | null {
  if (!raw || typeof raw !== 'object') return null;
  const { gpt, claude, scene, codeScene, glow, motion } = raw as Record<string, unknown>;
  if (!isColor(gpt) || !isColor(claude) || !isScene(scene)) return null;
  if (codeScene !== null && !isScene(codeScene)) return null;
  if (typeof glow !== 'string' || !Object.hasOwn(GLOWS, glow) || typeof motion !== 'boolean') return null;
  return { gpt, claude, scene, codeScene, glow: glow as Glow, motion };
}

// ---------- Colori ----------

type Lab = [l: number, a: number, b: number];

function toLab(hex: string): Lab {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Colore con luminosità (0-1), intensità e tinta dati. Se lo schermo non può mostrarlo, lo rende meno intenso. */
function fromLch(L: number, chroma: number, hue: number): string {
  for (let c = chroma; ; c = Math.max(0, c - 0.005)) {
    const a = c * Math.cos(hue);
    const b = c * Math.sin(hue);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (c > 0 && rgb.some((v) => v < -0.0005 || v > 1.0005)) continue;
    return `#${rgb
      .map((v) => {
        const x = Math.min(1, Math.max(0, v));
        const e = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
        return Math.round(e * 255)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')}`;
  }
}

function lch(hex: string): [l: number, c: number, h: number] {
  const [l, a, b] = toLab(hex);
  return [l, Math.hypot(a, b), Math.atan2(b, a)];
}

/** Il colore scelto, schiarito o scurito quanto basta perché si veda bene sul fondo scuro. */
export function readable(hex: string): string {
  const [l, c, h] = lch(hex);
  return l >= 0.74 && l <= 0.88 ? hex : fromLch(Math.min(0.88, Math.max(0.74, l)), c, h);
}

/** Vero se i due colori si confondono. */
export function tooClose(a: string, b: string): boolean {
  const [x, y] = [toLab(readable(a)), toLab(readable(b))];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 0.07;
}

/** La stessa tinta, più scura: come luce sullo sfondo non deve coprire il testo. */
function asLight(hex: string): string {
  const [, c, h] = lch(hex);
  return fromLch(0.63, c, h);
}

function sceneOf(id: string): Scene {
  const known = SCENES.find((s) => s.id === id);
  if (known || !isColor(id)) return known ?? SCENES[0];
  // Ambiente da un colore: la sua tinta al centro e due vicine ai lati.
  const [, c, h] = lch(id);
  const chroma = Math.min(c, 0.13);
  const light = (l: number, turn: number) => fromLch(l, chroma, h + turn);
  return {
    id,
    label: 'Il tuo colore',
    ink: fromLch(0.15, Math.min(c, 0.022), h),
    tone: fromLch(0.2, Math.min(c, 0.026), h),
    left: light(0.6, 0),
    right: light(0.6, 0.7),
    deep: light(0.48, -0.6),
  };
}

/** Variabili CSS dell'aspetto, usate in globals.css. */
export function lookVars(look: Look, scene = look.scene): Record<`--${string}`, string> {
  const s = sceneOf(scene);
  const gpt = readable(look.gpt);
  const claude = readable(look.claude);
  return {
    '--color-gpt': gpt,
    '--color-claude': claude,
    '--color-ink': s.ink,
    '--color-tone': s.tone,
    '--light-left': s.left ?? asLight(gpt),
    '--light-right': s.right ?? asLight(claude),
    '--light-deep': s.deep,
    '--glow': String(GLOWS[look.glow]),
    // Con le luci intense i testi secondari si schiariscono, per restare leggibili.
    ...(look.glow === 'strong' && { '--color-muted': '#dcdfe5', '--color-faint': '#ccd0d8' }),
  };
}
