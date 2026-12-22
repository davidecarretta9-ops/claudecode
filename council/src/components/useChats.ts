'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { applyEvent } from '@/lib/turn';
import type { ChatSummary, Turn, TurnEvent } from '@/lib/types';
import { followStream } from './stream';

type StreamMessage = TurnEvent | { type: 'snapshot'; turn: Turn };

/** Sessioni e domande, tenute aggiornate dallo stream anche per le sessioni non in primo piano. */
export function useChats(initial: ChatSummary[]) {
  const [chats, setChats] = useState(initial);
  const [turns, setTurns] = useState<Record<string, Turn[]>>({});
  const streams = useRef(new Map<string, () => void>());

  const patchTurn = useCallback((chatId: string, turnId: string, fn: (t: Turn) => Turn) => {
    setTurns((all) => {
      const list = all[chatId];
      return list ? { ...all, [chatId]: list.map((t) => (t.id === turnId ? fn(t) : t)) } : all;
    });
  }, []);

  const loadRef = useRef<(id: string) => Promise<void>>(async () => {});

  /** Segue una discussione in corso. */
  const follow = useCallback(
    (chatId: string, turnId: string) => {
      if (streams.current.has(turnId)) return;
      const close = followStream<StreamMessage>(`/api/turns/${turnId}/stream`, {
        onBatch: (batch) =>
          patchTurn(chatId, turnId, (t) => batch.reduce((s, m) => (m.type === 'snapshot' ? m.turn : applyEvent(s, m)), t)),
        onClose: () => streams.current.delete(turnId),
        onLost: () => void loadRef.current(chatId).catch(() => {}),
      });
      streams.current.set(turnId, close);
    },
    [patchTurn],
  );

  /** Carica le domande di una sessione e, se una è in corso, la segue. */
  const load = useCallback(
    async (chatId: string) => {
      const res = await api.chat(chatId);
      setTurns((all) => ({ ...all, [chatId]: res.turns }));
      setChats((list) => list.map((c) => (c.id === chatId ? res.chat : c)));
      for (const t of res.turns) if (t.status === 'running') follow(chatId, t.id);
    },
    [follow],
  );
  loadRef.current = load;

  useEffect(() => {
    const open = streams.current;
    return () => open.forEach((close) => close());
  }, []);

  /** Inserisce una domanda appena creata e porta la sessione in cima alla cronologia. */
  const addTurn = useCallback(
    (chatId: string, turn: Turn, opts: { chat?: ChatSummary; replaced?: string } = {}) => {
      setTurns((all) => ({
        ...all,
        [chatId]: [...(all[chatId] ?? []).filter((t) => t.id !== opts.replaced), turn],
      }));
      setChats((list) => {
        const chat = opts.chat ?? list.find((c) => c.id === chatId);
        return chat ? [{ ...chat, updatedAt: Date.now() }, ...list.filter((c) => c.id !== chatId)] : list;
      });
      follow(chatId, turn.id);
    },
    [follow],
  );

  const replaceChat = useCallback((chat: ChatSummary) => {
    setChats((list) => list.map((c) => (c.id === chat.id ? chat : c)));
  }, []);

  const removeChat = useCallback(
    async (chatId: string) => {
      try {
        await api.deleteChat(chatId);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e; // già eliminata altrove
      }
      setChats((list) => list.filter((c) => c.id !== chatId));
      setTurns(({ [chatId]: _gone, ...rest }) => rest);
    },
    [],
  );

  const runningIds = useMemo(
    () => new Set(Object.keys(turns).filter((id) => turns[id].some((t) => t.status === 'running'))),
    [turns],
  );

  return { chats, turns, runningIds, load, addTurn, replaceChat, removeChat };
}
