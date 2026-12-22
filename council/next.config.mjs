import { existsSync } from 'node:fs';

const agents = ['@anthropic-ai/claude-agent-sdk', '@openai/codex-sdk'];
// Sono facoltativi (`npm install --omit=optional`): senza, mancano anche le loro definizioni dei tipi.
const installed = agents.every((name) => existsSync(new URL(`./node_modules/${name}`, import.meta.url)));

const dev = process.env.NODE_ENV !== 'production';

// Le risposte dei modelli sono contenuto non fidato: la CSP impedisce che un
// Markdown malevolo carichi immagini o script da altri siti.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  // I video scelti dall'utente si aprono nel browser per ricavarne i fotogrammi.
  "media-src 'self' blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  // Contengono un programma da avviare: vanno usati come sono installati, non incorporati nella build.
  serverExternalPackages: agents,
  typescript: { ignoreBuildErrors: !installed },
  turbopack: { root: import.meta.dirname },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      {
        // Un allegato arriva dall'esterno: aperto da solo non deve poter eseguire nulla.
        // Sta qui e non nella route perché queste intestazioni vincono su quelle delle route.
        source: '/api/files/:id',
        headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'; sandbox" }],
      },
    ];
  },
};
