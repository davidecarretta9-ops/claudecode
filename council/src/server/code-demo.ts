import type { CodeItem } from '@/lib/code';
import type { Agent } from './code-agents';
import { sleep } from './demo';

const DIFF = `-const saluto = 'ciao';
+const saluto = 'buongiorno';
 console.log(saluto);`;

const OUTRO = (what: string, cloud: boolean) =>
  `**Questa è una demo:** non ho letto né modificato nessun file. ${what}\n\nPer lavorare davvero, collega ${cloud ? 'GitHub e i tuoi abbonamenti' : 'la chiave API'} dalle impostazioni e disattiva la modalità demo.`;

/** Lavoro simulato: mostra come funziona, senza toccare la cartella e senza costi. */
export const demoAgent: Agent = async ({ config, stage, signal, emit, ask }) => {
  let n = 0;
  const show = async (item: CodeItem, ms = 900, done: Partial<CodeItem> = {}) => {
    emit({ type: 'item', item });
    await sleep(ms, signal);
    emit({ type: 'item', item: { ...item, status: 'done', ...done } as CodeItem });
  };
  const id = () => `demo-${++n}`;
  const say = async (text: string) => {
    const item: CodeItem = { id: id(), status: 'running', kind: 'text', text: '' };
    emit({ type: 'item', item });
    for (const word of text.split(/(?<=\s)/)) {
      emit({ type: 'delta', id: item.id, text: word });
      await sleep(25, signal);
    }
    emit({ type: 'item', item: { ...item, status: 'done', text } });
  };

  try {
    if (stage === 'brief') {
      await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' });
      return await say('Il saluto è scritto solo in `esempio.js`: cambia quella riga, poi avvia il programma per provarlo.');
    }
    await say('Guardo com’è fatto il progetto.');
    await show({ id: id(), status: 'running', kind: 'look', text: 'Cerca “saluto”' });
    await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' });
    let allowed = config.access !== 'read';
    if (config.access === 'ask' && config.provider === 'anthropic') {
      const answer = await ask({ title: 'Posso modificare questo file?', detail: 'esempio.js', diff: DIFF, always: true });
      allowed = answer.allow;
    }
    if (allowed) {
      await show({ id: id(), status: 'running', kind: 'edit', files: [{ path: 'esempio.js', kind: 'update', diff: DIFF }] });
      await show({ id: id(), status: 'running', kind: 'command', command: 'node esempio.js', output: '' }, 1200, {
        output: 'buongiorno',
      } as Partial<CodeItem>);
    }
    await say(
      OUTRO(allowed ? 'Fuori dalla demo avrei cambiato il saluto e provato il programma.' : 'Senza permesso avrei solo descritto la modifica.', !!config.cloud),
    );
  } catch (e) {
    if (!signal.aborted) throw e;
  }
};
