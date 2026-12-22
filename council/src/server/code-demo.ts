import type { CodeItem } from '@/lib/code';
import type { Agent } from './code-agents';
import { sleep } from './demo';

const DIFF = `-const saluto = 'ciao';
+const saluto = 'buongiorno';
 console.log(saluto);`;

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
    if (stage === 'plan') {
      await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' }, config.provider === 'openai' ? 1000 : 1600);
      return await say(
        config.provider === 'openai'
          ? '**Piano:** cambiare il saluto in `esempio.js` ed eseguire il programma per verificarlo.'
          : '**Piano:** cambiare il saluto in `esempio.js`. Attenzione: lo stesso testo potrebbe comparire in altri file.',
      );
    }
    if (stage === 'review') {
      await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' }, 1400);
      return await say('Il saluto è cambiato, il programma funziona e non ci sono altri file da correggere.\n\nVERDETTO: CONCORDO');
    }
    await say('Guardo com’è fatto il progetto.');
    await show({ id: id(), status: 'running', kind: 'look', text: 'Cerca “saluto”' });
    await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' });
    let allowed = config.access !== 'read';
    if (config.access === 'ask') {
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
      `**Questa è una demo:** non ho letto né modificato nessun file. ${
        allowed ? 'Con le chiavi vere avrei cambiato il saluto e provato il programma.' : 'Senza permesso avrei solo descritto la modifica.'
      }\n\nPer lavorare davvero, collega la chiave API dalle impostazioni e disattiva la modalità demo.`,
    );
  } catch (e) {
    if (!signal.aborted) throw e;
  }
};
