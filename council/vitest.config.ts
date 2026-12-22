import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
  test: {
    include: ['tests/**/*.test.ts'],
    // I test degli abbonamenti li riaccendono, con programmi finti: nessun test deve usare un accesso vero.
    env: { COUNCIL_PLAN: 'off' },
  },
});
