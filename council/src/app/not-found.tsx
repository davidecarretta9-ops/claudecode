import { Lights } from '@/components/Lights';

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <Lights mood="idle" />
      <div className="glass grid gap-5 rounded-[28px] px-10 py-9 text-center">
        <h1 className="text-2xl font-semibold">Pagina non trovata</h1>
        <a href="/" className="press chip rounded-full px-5 py-2.5 font-medium">
          Torna a Council
        </a>
      </div>
    </main>
  );
}
