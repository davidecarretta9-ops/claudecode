import { partsOf, type Split } from '@/lib/split';
import type { Provider } from '@/lib/types';
import { cx, Mark } from './ui';

/** Le parti di un lavoro diviso. Con `names` raggruppate sotto il nome di chi le fa, senza quando il nome è già scritto sopra. */
export function PartList({ split, names, className }: { split: Split; names?: Record<Provider, string>; className?: string }) {
  if (!names) return <List split={split} className={className} />;
  return (
    <div className={cx('space-y-3 text-[15px]', className)}>
      <dl className="space-y-3">
      {(['openai', 'anthropic'] as const).map((p) => {
        const parts = partsOf(split, p);
        return (
          parts.length > 0 && (
            <div key={p}>
              <dt className="mb-1 flex items-center gap-2 font-medium">
                <Mark provider={p} size={14} /> {names[p]}
              </dt>
              <dd>
                <List split={{ parts }} />
              </dd>
            </div>
          )
        );
      })}
      </dl>
      {split.first && <p className="text-sm text-muted">Comincia {names[split.first]}, poi l’altro.</p>}
    </div>
  );
}

function List({ split, className }: { split: Split; className?: string }) {
  return (
    <ul className={cx('space-y-1.5 text-[15px]', className)}>
      {split.parts.map((p, i) => (
        <li key={i} className="[overflow-wrap:anywhere]">
          {p.title}
          {p.files && <span className="block text-sm text-muted">{p.files.join(', ')}</span>}
        </li>
      ))}
    </ul>
  );
}
