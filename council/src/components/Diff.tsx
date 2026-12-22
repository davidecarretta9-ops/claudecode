import { cx } from './ui';

/** Righe tolte e aggiunte. Il segno resta visibile: il colore da solo non basta a distinguerle. */
export function Diff({ text, className }: { text: string; className?: string }) {
  return (
    <pre className={cx('overflow-auto py-2 font-mono text-[13px] leading-relaxed', className)}>
      <code className="block w-max min-w-full">
        {text.split('\n').map((line, i) => {
          const header = /^(diff |index |--- |\+\+\+ |@@|new file|deleted file|similarity|rename )/.test(line);
          return (
            <span
              key={i}
              className={cx(
                'block px-4 whitespace-pre',
                header
                  ? 'text-faint'
                  : line.startsWith('+')
                    ? 'bg-[#2f9e6b]/20 text-[#b8f0d3]'
                    : line.startsWith('-')
                      ? 'bg-[#e05a4f]/20 text-[#ffc9c4]'
                      : 'text-muted',
              )}
            >
              {line || ' '}
            </span>
          );
        })}
      </code>
    </pre>
  );
}
