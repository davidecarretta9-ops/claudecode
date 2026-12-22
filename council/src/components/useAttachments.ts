'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from '@/lib/api';
import { attachmentsProblem, kindOf, MAX_ATTACHMENTS, type Attachment, type AttachmentKind } from '@/lib/attachments';
import { prepare } from './media';

/** Un allegato scelto ma non ancora inviato. */
export interface Draft {
  key: number;
  name: string;
  kind: AttachmentKind;
  progress?: string;
  error?: string;
  /** Presente quando è pronto. */
  file?: Attachment;
}

let counter = 0;

/** Gli allegati del messaggio che si sta scrivendo. */
export function useAttachments() {
  const [items, setItems] = useState<Draft[]>([]);
  const [extra, setExtra] = useState(false);
  const jobs = useRef(new Map<number, AbortController>());
  const count = useRef(0);
  count.current = items.length;
  // Video e audio lunghi occupano molta memoria: se ne prepara uno alla volta.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    const open = jobs.current;
    return () => open.forEach((job) => job.abort());
  }, []);

  const add = useCallback((list: File[]) => {
    const room = Math.max(0, MAX_ATTACHMENTS - count.current);
    setExtra(list.length > room);
    const fresh = list.slice(0, room).map((source) => ({
      source,
      draft: { key: ++counter, name: source.name || 'immagine.png', kind: kindOf(source.name, source.type), progress: 'In attesa' } as Draft,
    }));
    count.current += fresh.length;
    setItems((all) => [...all, ...fresh.map((f) => f.draft)]);
    for (const { source, draft } of fresh) {
      const job = new AbortController();
      jobs.current.set(draft.key, job);
      const patch = (p: Partial<Draft>) => {
        if (!job.signal.aborted) setItems((all) => all.map((d) => (d.key === draft.key ? { ...d, ...p } : d)));
      };
      queue.current = queue.current.then(async () => {
        if (job.signal.aborted) return;
        try {
          const file = await prepare(source, draft.kind, { signal: job.signal, onProgress: (progress) => patch({ progress }) });
          if (job.signal.aborted) void api.discardFile(file.id).catch(() => {});
          else patch({ file, progress: undefined });
        } catch (e) {
          patch({ error: errorText(e), progress: undefined });
        } finally {
          jobs.current.delete(draft.key);
        }
      });
    }
  }, []);

  const remove = useCallback(
    (key: number) => {
      jobs.current.get(key)?.abort();
      setExtra(false);
      const file = items.find((d) => d.key === key)?.file;
      if (file) void api.discardFile(file.id).catch(() => {}); // il server la toglierebbe comunque dopo un giorno
      setItems((all) => all.filter((d) => d.key !== key));
    },
    [items],
  );

  /** Dopo l'invio: gli allegati ora appartengono alla conversazione. */
  const clear = useCallback(() => {
    setItems([]);
    setExtra(false);
  }, []);

  return useMemo(() => {
    const files = items.flatMap((d) => d.file ?? []);
    const problem = attachmentsProblem(files);
    return {
      items,
      ids: files.map((f) => f.id),
      /** Qualcosa non è pronto o non va bene: il messaggio non può partire. */
      blocked: files.length < items.length || !!problem,
      problem: problem ?? (extra ? `Puoi allegare al massimo ${MAX_ATTACHMENTS} file per messaggio.` : null),
      add,
      remove,
      clear,
    };
  }, [items, extra, add, remove, clear]);
}
