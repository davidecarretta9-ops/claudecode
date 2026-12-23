'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { applyCodeEvent, type CodeConfig, type CodeEvent, type CodeSessionSummary, type CodeTask } from '@/lib/code';
import { followStream } from './stream';

type StreamMessage = CodeEvent | { type: 'snapshot'; task: CodeTask };

/** Sessioni della modalità Code. I lavori in corso si seguono anche quando la loro sessione non è aperta. */
export function useCode(initial: CodeSessionSummary[]) {
  const [sessions, setSessions] = useState(initial);
  const [tasks, setTasks] = useState<Record<string, CodeTask[]>>({});
  const streams = useRef(new Map<string, () => void>());
  const loadRef = useRef<(id: string) => Promise<void>>(async () => {});

  const patchSession = useCallback((id: string, patch: Partial<CodeSessionSummary>) => {
    setSessions((list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  const follow = useCallback(
    (sessionId: string, taskId: string) => {
      if (streams.current.has(taskId)) return;
      const close = followStream<StreamMessage>(`/api/code/tasks/${taskId}/stream`, {
        onBatch: (batch) => {
          setTasks((all) => {
            const list = all[sessionId];
            if (!list) return all;
            const next = (t: CodeTask) => batch.reduce((s, m) => (m.type === 'snapshot' ? m.task : applyCodeEvent(s, m)), t);
            return { ...all, [sessionId]: list.map((t) => (t.id === taskId ? next(t) : t)) };
          });
          for (const m of batch) {
            if (m.type === 'snapshot') patchSession(sessionId, { runningId: taskId, asking: !!m.task.ask });
            else if (m.type === 'ask') patchSession(sessionId, { asking: !!m.ask });
            else if (m.type === 'end') patchSession(sessionId, { runningId: undefined, asking: false, updatedAt: Date.now() });
          }
        },
        onClose: () => streams.current.delete(taskId),
        onLost: () => void loadRef.current(sessionId).catch(() => {}),
      });
      streams.current.set(taskId, close);
    },
    [patchSession],
  );

  const load = useCallback(
    async (id: string) => {
      const res = await api.code(id);
      setTasks((all) => ({ ...all, [id]: res.tasks }));
      setSessions((list) => list.map((s) => (s.id === id ? res.session : s)));
      if (res.session.runningId) follow(id, res.session.runningId);
    },
    [follow],
  );
  loadRef.current = load;

  const first = useRef(initial);
  useEffect(() => {
    for (const s of first.current) if (s.runningId) follow(s.id, s.runningId);
    const open = streams.current;
    return () => open.forEach((close) => close());
  }, [follow]);

  const add = useCallback(
    ({ session, task }: { session: CodeSessionSummary; task: CodeTask }) => {
      setTasks((all) => ({ ...all, [session.id]: [...(all[session.id] ?? []).filter((t) => t.id !== task.id), task] }));
      setSessions((list) => [session, ...list.filter((s) => s.id !== session.id)]);
      follow(session.id, task.id);
      return session.id;
    },
    [follow],
  );

  const start = useCallback(async (config: CodeConfig, prompt: string, files: string[], guide?: boolean) => add(await api.startCode(config, prompt, files, guide)), [add]);
  const send = useCallback(async (id: string, prompt: string, files: string[], guide?: boolean) => add(await api.continueCode(id, prompt, files, guide)), [add]);

  const update = useCallback(async (id: string, patch: { title?: string; config?: CodeConfig }) => {
    const { session } = await api.updateCode(id, patch);
    setSessions((list) => list.map((s) => (s.id === id ? session : s)));
  }, []);

  const pull = useCallback(async (id: string) => {
    const { task } = await api.pullCode(id);
    setTasks((all) => ({ ...all, [id]: (all[id] ?? []).map((t) => (t.id === task.id ? task : t)) }));
  }, []);

  const remove = useCallback(async (id: string) => {
    try {
      await api.deleteCode(id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e; // già eliminata altrove
    }
    setSessions((list) => list.filter((s) => s.id !== id));
    setTasks(({ [id]: _gone, ...rest }) => rest);
  }, []);

  return { sessions, tasks, load, start, send, update, pull, remove };
}
