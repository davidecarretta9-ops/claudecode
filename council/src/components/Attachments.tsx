'use client';

import { AudioLines, Download, FileText, Film, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { clock, fileSize, fileUrl, type Attachment, type AttachmentKind } from '@/lib/attachments';
import { formatCost } from '@/lib/format';
import { cx, Dialog } from './ui';

const ICON = { image: ImageIcon, audio: AudioLines, video: Film, file: FileText };

export function KindIcon({ kind, size }: { kind: AttachmentKind; size: number }) {
  const Icon = ICON[kind];
  return <Icon size={size} />;
}

const pictureOf = ({ id, kind, frames }: Attachment) =>
  kind === 'image' ? fileUrl(id, 'view') : frames ? fileUrl(id, Math.floor(frames.length / 2)) : null;

/** Gli allegati di un messaggio già inviato. Un clic mostra ciò che hanno ricevuto i modelli. */
export function Attachments({ list }: { list: Attachment[] }) {
  const [open, setOpen] = useState<Attachment | null>(null);
  return (
    <>
      <ul aria-label="Allegati" className="ml-auto flex max-w-[85%] flex-wrap items-end justify-end gap-2">
        {[...list.filter(pictureOf), ...list.filter((a) => !pictureOf(a))].map((a) => {
          const picture = pictureOf(a);
          return (
            <li key={a.id} className="max-w-full">
              <button
                type="button"
                onClick={() => setOpen(a)}
                title={a.name}
                aria-label={`Apri ${a.name}`}
                className={cx(
                  'press pane relative block max-w-full overflow-hidden rounded-[22px] text-left',
                  !picture && 'flex items-center gap-3 py-2.5 pr-4 pl-2.5',
                )}
              >
                {picture ? (
                  <>
                    <img
                      src={picture}
                      alt={a.name}
                      loading="lazy"
                      className={cx('object-cover', list.length > 1 ? 'size-32 sm:size-36' : 'h-52 w-auto max-w-full min-w-24')}
                    />
                    {a.kind === 'video' && (
                      <span className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 text-sm text-white">
                        <Film size={14} /> {clock(a.seconds ?? 0)}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-fill text-muted">
                      <KindIcon kind={a.kind} size={18} />
                    </span>
                    <span className="min-w-0 leading-snug">
                      <span className="block max-w-64 truncate font-medium">{a.name}</span>
                      <span className="block text-sm text-muted">{a.kind === 'audio' ? clock(a.seconds ?? 0) : fileSize(a.size)}</span>
                    </span>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {open && <Preview file={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Preview({ file: a, onClose }: { file: Attachment; onClose: () => void }) {
  return (
    <Dialog title={a.name} onClose={onClose} width="max-w-3xl">
      <div className="space-y-5">
        {a.note && <p className="text-muted">{a.note}</p>}
        {a.kind === 'image' && (
          <img src={fileUrl(a.id, 'view')} alt={a.name} className="mx-auto max-h-[70dvh] max-w-full rounded-2xl" />
        )}
        {a.frames && (
          <section>
            <h3 className="font-semibold">Fotogrammi mostrati ai modelli</h3>
            <ul className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {a.frames.map((t, i) => (
                <li key={i} className="text-sm text-muted">
                  <img src={fileUrl(a.id, i)} alt={`Fotogramma a ${clock(t)}`} loading="lazy" className="aspect-video w-full rounded-xl bg-fill object-contain" />
                  <span className="mt-1 block">{clock(t)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {(a.text || a.kind === 'audio') && (
          <section>
            <h3 className="font-semibold">{a.seconds ? 'Trascrizione' : 'Testo letto dai modelli'}</h3>
            {a.text ? <Text id={a.id} /> : <p className="mt-2 text-muted">Non si sente nessuno parlare.</p>}
          </section>
        )}
        {a.kind === 'file' && !a.text && <p className="text-muted">I modelli ricevono il PDF intero, figure comprese.</p>}
        <p className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
          {a.original && (
            <a href={fileUrl(a.id, 'original')} className="press chip flex min-h-11 items-center gap-2 rounded-full px-5 text-base text-text">
              <Download size={16} /> Scarica
            </a>
          )}
          <span>{fileSize(a.size)}</span>
          {!!a.cost && <span>Trascrizione: {formatCost(a.cost)}</span>}
        </p>
      </div>
    </Dialog>
  );
}

function Text({ id }: { id: string }) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    let current = true;
    fetch(fileUrl(id, 'text'))
      .then((r) => (r.ok ? r.text() : Promise.reject()))
      .catch(() => 'Il testo non è più disponibile.')
      .then((t) => current && setText(t));
    return () => {
      current = false;
    };
  }, [id]);
  return (
    <p className="pane mt-3 max-h-[45dvh] overflow-y-auto rounded-2xl px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
      {text ?? 'Carico…'}
    </p>
  );
}
