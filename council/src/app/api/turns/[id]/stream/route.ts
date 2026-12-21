import { getChat } from '@/server/db';
import { authed, HttpError } from '@/server/http';
import { follow, liveTurn } from '@/server/runs';

/**
 * Racconta in diretta una discussione (Server-Sent Events).
 * Il primo messaggio è sempre lo stato completo: se la connessione cade, il browser
 * si ricollega da solo e riparte da lì senza perdere nulla.
 */
export const GET = authed<{ id: string }>(async (req, userId, { id }) => {
  const turn = liveTurn(id);
  // 204 dice a EventSource di non riprovare: la discussione è finita, lo stato è nel database.
  if (!turn) return new Response(null, { status: 204 });
  if (!getChat(userId, turn.chatId)) throw new HttpError(404, 'Discussione non trovata.');

  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (data: unknown) => controller.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`));
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {
          // già chiuso dal browser
        }
      };
      const sub = follow(id, (ev) => {
        if (closed) return;
        send(ev);
        if (ev.type === 'end') close();
      });
      // Alcuni proxy chiudono le connessioni silenziose: un commento ogni 15 secondi le tiene vive.
      const ping = setInterval(() => !closed && controller.enqueue(enc.encode(': ping\n\n')), 15_000);
      cleanup = () => {
        clearInterval(ping);
        sub?.unfollow();
      };
      if (!sub) return close();
      send({ type: 'snapshot', turn: sub.turn });
      req.signal.addEventListener('abort', close);
    },
    cancel: () => cleanup(),
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
});
