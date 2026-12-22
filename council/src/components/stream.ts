/**
 * Segue un lavoro in corso sul server. `onBatch` riceve i messaggi a gruppi: i frammenti di testo
 * arrivano a decine al secondo e applicarli uno a uno sovraccaricherebbe la pagina.
 * `onLost` avvisa che il lavoro è finito mentre non eravamo collegati: va riletto dal server.
 */
export function followStream<M extends { type: string }>(
  url: string,
  { onBatch, onClose, onLost }: { onBatch: (batch: M[]) => void; onClose: () => void; onLost: () => void },
): () => void {
  const source = new EventSource(url);
  let queue: M[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const batch = queue;
    queue = [];
    if (batch.length) onBatch(batch);
  };
  const close = () => {
    source.close();
    flush();
    onClose();
  };

  source.onmessage = (e) => {
    const msg = JSON.parse(e.data) as M;
    queue.push(msg);
    if (msg.type === 'end') close();
    else timer ??= setTimeout(flush, 50);
  };
  source.onerror = () => {
    // CONNECTING: il browser sta già riprovando. CLOSED: il lavoro è finito.
    if (source.readyState !== EventSource.CLOSED) return;
    close();
    onLost();
  };
  return close;
}
