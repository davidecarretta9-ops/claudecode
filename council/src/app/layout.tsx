import 'katex/dist/katex.min.css';
import './globals.css';
import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Council',
  description: 'ChatGPT e Claude discutono tra loro prima di darti una risposta sola.',
};
// `cover`: su iPhone lo sfondo arriva fino ai bordi, i margini di sicurezza sono gestiti nella pagina.
export const viewport: Viewport = { themeColor: '#0a0c11', colorScheme: 'dark', viewportFit: 'cover' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="it">
      <body>{children}</body>
    </html>
  );
}
