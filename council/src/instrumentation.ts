/** Next la chiama una volta all'avvio del server: da qui parte la sveglia dei bot. */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startScheduler } = await import('./server/bots');
    startScheduler();
    const { sweepFiles } = await import('./server/files');
    sweepFiles();
  }
}
