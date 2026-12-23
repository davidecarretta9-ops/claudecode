'use client';

import { Check, Copy } from 'lucide-react';
import { memo, useDeferredValue, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { formulas } from '@/lib/formulas';
import { cx } from './ui';

export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Senza HTTPS il browser nega gli appunti: si ripiega sul metodo precedente.
      const area = document.createElement('textarea');
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return { copied, copy };
}

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const ref = useRef<HTMLPreElement>(null);
  const { copied, copy } = useCopy();
  const className = (children as ReactElement<{ className?: string }>)?.props?.className ?? '';
  const language = /language-([\w+#-]+)/.exec(className)?.[1];
  return (
    <div className="wide overflow-hidden rounded-[18px] bg-black/40 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)]">
      <div className="flex items-center justify-between border-b border-line py-0.5 pr-1.5 pl-4 text-sm text-muted">
        <span>{language ?? 'testo'}</span>
        <button
          type="button"
          className="press flex items-center gap-1.5 rounded-full px-3 py-1.5 hover:text-text"
          onClick={() => copy(ref.current?.textContent ?? '')}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copiato' : 'Copia'}
        </button>
      </div>
      <pre ref={ref} className="overflow-x-auto p-4 font-mono text-[0.88em] leading-relaxed [overflow-wrap:normal]">
        {children}
      </pre>
    </div>
  );
}

const components: Components = {
  pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
  table: ({ node: _node, ...props }) => (
    <div className="wide overflow-x-auto">
      <table {...props} />
    </div>
  ),
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
  // Le immagini esterne potrebbero trasmettere dati a terzi: si mostrano come link.
  img: ({ src, alt }) => (
    <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer noopener">
      {alt || 'Immagine'}
    </a>
  ),
};

/** Un solo `$` può essere un prezzo: le formule vere le riconosce `formulas`. */
const MATH: [typeof remarkMath, { singleDollarTextMath: boolean }] = [remarkMath, { singleDollarTextMath: false }];

const Rendered = memo(function Rendered({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, MATH]} rehypePlugins={[rehypeKatex, rehypeHighlight]} components={components}>
      {formulas(text)}
    </ReactMarkdown>
  );
});

/** Durante lo streaming il testo cambia di continuo: il disegno segue senza bloccare la pagina. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cx('prose-council', className)}>
      <Rendered text={useDeferredValue(text)} />
    </div>
  );
}
