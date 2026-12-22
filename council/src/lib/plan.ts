// Uso con gli abbonamenti: Council avvia i programmi ufficiali di Claude e Codex, con l'accesso fatto
// dall'utente sul computer. Non vede password o token.

import type { Provider, User } from './types';

/** `other`: il programma è collegato, ma in un modo che si paga a consumo. */
export type PlanState = 'ready' | 'other' | 'none' | 'missing';
export type PlanLinks = Record<Provider, PlanState>;

export const PLAN_LOGIN: Record<Provider, string> = {
  anthropic: 'npx @anthropic-ai/claude-code auth login',
  openai: 'npx codex login',
};
export const PLAN_LOGOUT: Record<Provider, string> = {
  anthropic: 'npx @anthropic-ai/claude-code auth logout',
  openai: 'npx codex logout',
};

/** Con gli abbonamenti e nella demo i due modelli si propongono sempre insieme. Con le chiavi, solo chi ce l'ha. */
export const canPropose = (user: User, p: Provider) => user.demo || user.source === 'plan' || !!user.keys[p];
