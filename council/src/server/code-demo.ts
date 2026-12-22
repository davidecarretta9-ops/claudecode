import type { CodeItem } from '@/lib/code';
import type { Agent } from './code-agents';
import { sleep } from './demo';

const DIFF = `-const saluto = 'ciao';
+const saluto = 'buongiorno';
 console.log(saluto);`;

const OUTRO = (what: string, cloud: boolean) =>
  `**Questa è una demo:** non ho letto né modificato nessun file. ${what}\n\nPer lavorare davvero, collega ${cloud ? 'GitHub e i tuoi abbonamenti' : 'la chiave API'} dalle impostazioni e disattiva la modalità demo.`;

const divided = (parti: object[]) => `<divisione>\n${JSON.stringify({ parti, prima: null })}\n</divisione>`;
const PARTS = divided([
  { chi: 'Claude', cosa: 'Cambiare il saluto', file: ['esempio.js'] },
  { chi: 'Codex', cosa: 'Scrivere una prova automatica', file: ['prova.js'] },
]);
const OPINION = divided([
  { chi: 'Claude', cosa: 'Verificare dove compare il saluto' },
  { chi: 'Codex', cosa: 'Verificare dove compare il saluto' },
]);

/** Lavoro simulato: mostra come funziona, senza toccare la cartella e senza costi. */
export const demoAgent: Agent = async ({ config, granted, prompt, stage, signal, emit, ask }) => {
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
      return await say(
        `**Obiettivo:** cambiare il saluto del programma.\n\n**Contesto:** il testo è in \`esempio.js\`.\n\n**Cosa fare:** sostituire il saluto e lasciare invariato il resto.\n\n**Come verificare:** \`node esempio.js\` mostra il nuovo saluto.${
          prompt.includes('<divisione>') ? `\n\n${granted === 'read' ? OPINION : PARTS}` : ''
        }`,
      );
    }
    if (stage === 'plan') {
      await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' }, config.provider === 'openai' ? 1000 : 1600);
      return await say(
        config.provider === 'openai'
          ? 'Basta cambiare `esempio.js`: il testo non compare altrove.'
          : 'Basta cambiare `esempio.js`. Attenzione: lo stesso testo potrebbe comparire in altri file.',
      );
    }
    if (stage === 'review') {
      await show({ id: id(), status: 'running', kind: 'look', text: 'Legge esempio.js' }, 1400);
      return await say('Ho guardato le tue modifiche: il saluto è cambiato e il programma funziona. Per me possiamo chiudere.\n\nVERDETTO: CONCORDO');
    }
    if (stage === 'split') {
      return await say(`Cambiare il saluto e aggiungere una prova automatica.\n\n${PARTS}`);
    }
    if (stage === 'agree') {
      return await say('Mi va bene: le due parti sono separate e coprono tutta la richiesta.\n\nVERDETTO: CONCORDO');
    }
    if (stage === 'work' && config.provider === 'openai') {
      await show({ id: id(), status: 'running', kind: 'edit', files: [{ path: 'prova.js', kind: 'add' }] }, 2200);
      return await say('La prova controlla che il saluto sia “buongiorno”.');
    }
    if (stage === 'join') {
      await show({ id: id(), status: 'running', kind: 'look', text: 'Legge prova.js' });
      await show({ id: id(), status: 'running', kind: 'command', command: 'node prova.js', output: '' }, 1200, {
        output: 'Prova superata',
      } as Partial<CodeItem>);
      return await say(OUTRO('Fuori dalla demo le due AI si sarebbero divise il lavoro e avrebbero provato il risultato.', !!config.cloud));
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
      OUTRO(allowed ? 'Fuori dalla demo avrei cambiato il saluto e provato il programma.' : 'Senza permesso avrei solo descritto la modifica.', !!config.cloud),
    );
  } catch (e) {
    if (!signal.aborted) throw e;
  }
};
