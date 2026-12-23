'use client';

import { BRAIN, modelName, PROVIDER_NAME } from '@/lib/catalog';
import { formatDuration } from '@/lib/format';
import { withoutSplit } from '@/lib/split';
import { finalStep } from '@/lib/turn';
import type { Purpose } from '@/lib/tokens';
import type { Step, StepRole, Turn } from '@/lib/types';
import { Markdown } from './Markdown';
import { PartList } from './PartList';
import { SpentLine, SpentSummary } from './Spent';
import { Clamp, Happened, Message, Table, useNow } from './Talk';

const ABOUT: Record<StepRole, string> = {
  analysis: 'risponde',
  criteria: 'dice cosa controllerà',
  critique: 'commenta la risposta',
  review: 'cerca cosa non va',
  revision: 'corregge la proposta',
  synthesis: '',
  quick: 'prova con il modello più leggero',
  split: 'dice come procedere',
  agree: 'valuta il piano',
  part: 'risponde',
  check: 'controlla',
};

const STATUS = ['Preparano la prima risposta', 'Si confrontano', 'Preparano la risposta finale'];

/** Interventi che esistono solo perché sono in due. */
const TALKS = new Set<StepRole>(['split', 'agree', 'criteria', 'critique', 'review', 'check']);
const purposeOf = (s: Step, all: Step[]): Purpose =>
  TALKS.has(s.role) ? 'talk' : s.role === 'synthesis' && all.some((o) => o.role === 'analysis') ? 'join' : 'work';

/** Interventi in cui un modello risponde all'altro con un verdetto. */
const VERDICT: Partial<Record<StepRole, [yes: string, no: string]>> = {
  review: ['Concorda con la proposta', 'Non concorda, servono correzioni'],
  agree: ['Il piano va bene', 'Ha cambiato il piano'],
};

/** A quale messaggio dell'altro risponde un intervento. */
const REPLIES: Partial<Record<StepRole, StepRole[]>> = {
  split: ['agree'],
  agree: ['split'],
  critique: ['analysis'],
  review: ['analysis', 'revision'],
  revision: ['review'],
  check: ['part'],
};

/** La citazione serve solo se tra i due messaggi ce n'è un altro. */
export function quoted(steps: Step[], i: number): Step | undefined {
  const roles = REPLIES[steps[i].role];
  const at = steps.findLastIndex((s, j) => j < i && !!roles?.includes(s.role) && s.provider !== steps[i].provider && !!s.text);
  return at >= 0 && at < i - 1 ? steps[at] : undefined;
}

/** Cosa si sono scritti ChatGPT e Claude prima della risposta finale. Si chiude quando la risposta arriva. */
export function Roundtable({ turn, showMetrics, onInspect }: { turn: Turn; showMetrics: boolean; onInspect: () => void }) {
  const running = turn.status === 'running';
  const answering = !!finalStep(turn)?.text;
  const now = useNow(running);

  // Ha risposto uno solo: non c'è nessuna conversazione da mostrare.
  if (!running && turn.steps.length === 1 && turn.steps[0].role === 'synthesis') return null;

  const phase = turn.steps.at(-1)?.phase ?? 1;
  const elapsed = formatDuration(turn.ms ?? now - turn.createdAt);
  const status = running
    ? turn.config.mode === 'direct'
      ? `${PROVIDER_NAME[turn.config.writer === 'auto' ? 'openai' : turn.config.writer]} risponde`
      : answering
      ? 'Conversazione conclusa, risposta in arrivo'
      : turn.config.mode !== 'split'
        ? STATUS[phase - 1]
        : phase === 1
          ? `${PROVIDER_NAME[BRAIN]} decide come procedere`
          : `${PROVIDER_NAME[turn.steps.at(-1)!.provider]} lavora alla risposta`
    : turn.status === 'done'
      ? `Conversazione conclusa in ${elapsed}`
      : turn.status === 'stopped'
        ? 'Conversazione interrotta'
        : 'Conversazione non completata';

  return (
    <Table status={status} elapsed={elapsed} running={running} auto={!answering} onInspect={onInspect} foot={showMetrics && <SpentSummary steps={turn.steps.map((s) => ({ ...s, purpose: purposeOf(s, turn.steps) }))} />}>
      {turn.steps.map((s, i) => !s.joined && <Said key={s.id} step={s} quote={quoted(turn.steps, i)} turn={turn} showMetrics={showMetrics} />)}
    </Table>
  );
}

function Said({ step: s, quote, turn, showMetrics }: { step: Step; quote?: Step; turn: Turn; showMetrics: boolean }) {
  const spent = showMetrics && s.usage && <SpentLine usage={s.usage} />;
  const name = PROVIDER_NAME[s.provider];
  if (s.role === 'synthesis' && s.status !== 'error') {
    return (
      <Happened provider={s.provider} working={s.status === 'running'} spent={spent}>
        {s.status === 'running'
          ? `${name} ${s.split ? 'fa la sua parte e scrive la risposta finale' : 'scrive la risposta finale'}`
          : `${name} ${s.split ? 'ha fatto la sua parte e ha scritto' : 'ha scritto'} la risposta che leggi qui sotto`}
        {s.split && <PartList split={s.split} className="mt-1" />}
      </Happened>
    );
  }
  const verdict = VERDICT[s.role];
  const text = verdict || s.role === 'check' ? withoutSplit(s.text).replace(/\n+[*_`]*VERDETTO.*$/i, '') : s.role === 'split' ? withoutSplit(s.text) : s.role === 'quick' ? s.text.replace(/<passa.*/s, '') : s.text;
  const other = s.servedBy && s.servedBy !== s.model ? `, risponde ${modelName(s.provider, s.servedBy)}` : '';
  return (
    <Message
      provider={s.provider}
      name={name}
      about={(s.role === 'synthesis' ? 'scrive la risposta finale' : s.role === 'part' && s.split ? 'fa la sua parte' : s.role === 'split' && s.split ? 'decide chi fa cosa' : ABOUT[s.role]) + other}
      at={s.status === 'running' ? undefined : s.startedAt + (s.ms ?? 0)}
      spent={spent}
      live={turn.status === 'running'}
      typing={s.status === 'running' && !text}
      quote={quote && { provider: quote.provider, name: PROVIDER_NAME[quote.provider], text: withoutSplit(quote.text) }}
      verdict={
        s.status !== 'done'
          ? undefined
          : verdict && s.agrees !== undefined
            ? { agrees: !!s.agrees, text: verdict[s.agrees ? 0 : 1] }
            : s.role === 'check' && s.agrees
              ? { agrees: true, text: 'La risposta va bene' }
              : undefined
      }
      error={s.status === 'error' ? (s.error?.message ?? 'Non ha risposto.') : undefined}
    >
      {s.role === 'part' && s.split && <PartList split={s.split} className="mb-2 font-medium" />}
      {text && (
        <Clamp running={s.status === 'running'}>
          <Markdown text={text} />
        </Clamp>
      )}
      {s.truncated && <p className="mt-2 text-sm text-muted">Testo troncato: ha raggiunto la lunghezza massima.</p>}
      {(s.role === 'split' || s.role === 'agree') && s.split && s.split.parts.length > 0 && (
        <PartList split={s.split} names={PROVIDER_NAME} className="mt-3 border-t border-line pt-3 pb-1" />
      )}
    </Message>
  );
}
