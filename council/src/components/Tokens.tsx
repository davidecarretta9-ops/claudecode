'use client';

import { useState, type ReactNode } from 'react';
import { PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import { whenLabel } from '@/lib/bots';
import { formatInt, formatPercent } from '@/lib/format';
import { SHORT, WEEK, type PlanLimit, type PlanUse, type PlanUses } from '@/lib/limits';
import { addUsage, NO_USE, tokensOf, usageOf, type Period, type TokenArea, type TokenReport } from '@/lib/tokens';
import type { Provider, Usage } from '@/lib/types';
import { Segmented } from './form';
import { cx, Dialog, Logo, Mark } from './ui';

type Split = Record<Provider, number>;

const FILL: Record<Provider, string> = { openai: 'bg-gpt', anthropic: 'bg-claude' };

/** Quanta parte ha usato ognuno. I numeri accanto dicono la stessa cosa. */
function Bar({ use, className }: { use: Split; className?: string }) {
  const total = use.openai + use.anthropic;
  return (
    <span className={cx('flex gap-0.5 overflow-hidden rounded-full', !total && 'bg-fill-strong', className)} aria-hidden>
      {total > 0 &&
        PROVIDERS.map((p) => (
          <span key={p} className={cx('transition-[flex-grow] duration-600 ease-spring', FILL[p])} style={{ flexGrow: use[p] / total, flexBasis: 0 }} />
        ))}
    </span>
  );
}

/** Riquadro nella barra laterale: i token di oggi, che salgono mentre i modelli lavorano. */
export function TokenMeter({ report, onOpen }: { report: TokenReport; onOpen: () => void }) {
  const { today } = report.periods;
  const use: Split = { openai: tokensOf(usageOf(today, 'openai')), anthropic: tokensOf(usageOf(today, 'anthropic')) };
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Vedi il dettaglio di token e abbonamenti"
      className="press chip mx-3 mt-1 block rounded-[20px] px-4 py-3 text-left text-[15px] tabular-nums"
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="font-medium">Token di oggi</span>
        <span className="font-semibold">{formatInt(use.openai + use.anthropic)}</span>
      </span>
      <Bar use={use} className="my-2 h-1" />
      {PROVIDERS.map((p) => (
        <span key={p} className="flex items-center gap-2 text-sm text-muted">
          <Mark provider={p} size={12} working={report.working[p] > 0} />
          <span className="flex-1">{PROVIDER_NAME[p]}</span>
          <span>{formatInt(use[p])}</span>
        </span>
      ))}
      {report.plans && <PlanGlance plans={report.plans} />}
    </button>
  );
}

/** Abbonamenti in breve: quanto è già usato del limite di qualche ora e di quello della settimana. */
function PlanGlance({ plans }: { plans: PlanUses }) {
  const find = (p: Provider, id: string) => plans[p].limits.find((l) => l.id === id);
  const columns = [SHORT, WEEK].filter((id) => PROVIDERS.some((p) => find(p, id)));
  if (!columns.length) return null;
  const cell = 'w-14 text-right';
  return (
    <span className="mt-2.5 block border-t border-line pt-2.5 text-sm text-muted">
      <span className="flex">
        <span className="flex-1 font-medium text-text">Limite usato</span>
        {columns.map((id) => (
          <span key={id} className={cell}>
            {id === WEEK ? 'Sett.' : (find('openai', id) ?? find('anthropic', id))?.label}
          </span>
        ))}
      </span>
      {PROVIDERS.map((p) => (
        <span key={p} className="flex items-center gap-2">
          <Mark provider={p} size={12} />
          <span className="flex-1">{PROVIDER_NAME[p]}</span>
          <span className="flex">
            {columns.map((id) => {
              const l = find(p, id);
              return (
                <span key={id} className={cx(cell, l && l.used >= HIGH && 'font-semibold text-danger')}>
                  {l ? formatPercent(Math.round(l.used)) : '–'}
                </span>
              );
            })}
          </span>
        </span>
      ))}
    </span>
  );
}

/** Da qui in poi conviene saperlo. */
const HIGH = 90;

/** Riga in fondo a una conversazione. Si vede anche sul telefono, dove la barra laterale è chiusa. */
export function TokensHere({ report, id, onOpen }: { report: TokenReport | null; id: string; onOpen: () => void }) {
  if (report?.here?.id !== id) return null;
  const { use } = report.here;
  const who = PROVIDERS.filter((p) => use[p] > 0);
  if (!who.length) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Vedi il dettaglio dei token"
      className="press -mx-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[18px] px-3 py-2 text-left text-sm text-muted tabular-nums hover:text-text"
    >
      <span>Token di questa conversazione</span>
      {who.map((p) => (
        <span key={p} className="flex items-center gap-1.5">
          <Mark provider={p} size={12} working={report.working[p] > 0} /> {PROVIDER_NAME[p]} {formatInt(use[p])}
        </span>
      ))}
      {who.length > 1 && <span className="font-medium text-text">Insieme {formatInt(use.openai + use.anthropic)}</span>}
    </button>
  );
}

const PERIODS: { id: Period; label: string }[] = [
  { id: 'today', label: 'Oggi' },
  { id: 'week', label: '7 giorni' },
  { id: 'month', label: '30 giorni' },
];
const AREAS: { id: TokenArea; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'bot', label: 'Bot' },
  { id: 'code', label: 'Code' },
];

export function TokenDialog({ report, onClose }: { report: TokenReport; onClose: () => void }) {
  const [period, setPeriod] = useState<Period>('today');
  const table = report.periods[period];
  const use = { openai: usageOf(table, 'openai'), anthropic: usageOf(table, 'anthropic') };
  const both = addUsage(use.openai, use.anthropic);
  const parts: { label: string; of: (u: Usage) => number }[] = [
    { label: 'Nuovi in ingresso', of: (u) => u.input + u.cacheWrite },
    { label: 'Riletti', of: (u) => u.cacheRead },
    { label: 'In uscita', of: (u) => u.output },
  ];
  const areas = AREAS.filter(({ id }) => PROVIDERS.some((p) => table[p][id]));
  const busy = PROVIDERS.filter((p) => report.working[p] > 0);
  const area = (p: Provider, id: TokenArea) => tokensOf(table[p][id] ?? NO_USE);

  return (
    <Dialog title={report.plans ? 'Abbonamenti e token' : 'Token usati'} onClose={onClose}>
      <div className="space-y-6 tabular-nums">
        {report.plans && (
          <>
            <section className="space-y-6">
              {PROVIDERS.map((p) => (
                <PlanDetail key={p} provider={p} use={report.plans![p]} />
              ))}
              <p className="text-[15px] text-muted">
                Le percentuali arrivano da ChatGPT e Claude e comprendono tutto ciò che fai con l’account, anche fuori da Council. La parte di
                Council è una stima: è quanto sono salite mentre lavorava.
              </p>
            </section>
            <h3 className="border-t border-line pt-6 text-[17px] font-semibold">Token usati da Council</h3>
          </>
        )}
        <Segmented label="Periodo" value={period} onChange={(p) => setPeriod(p as Period)} options={PERIODS} />
        <div>
          <p className="text-[2.5rem] leading-none font-semibold tracking-[-0.03em]">{formatInt(tokensOf(both))}</p>
          <p className="mt-2 text-[15px] text-muted">
            {busy.length ? `${busy.map((p) => PROVIDER_NAME[p]).join(' e ')} ${busy.length > 1 ? 'lavorano' : 'lavora'} adesso: il numero sale in diretta.` : 'ChatGPT e Claude insieme.'}
          </p>
          <Bar use={{ openai: tokensOf(use.openai), anthropic: tokensOf(use.anthropic) }} className="mt-4 h-2" />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right text-[15px] max-sm:text-sm">
            <thead className="text-muted">
              <tr className="[&>th]:pb-2 [&>th]:font-medium">
                <th className="text-left">
                  <span className="sr-only">Tipo</span>
                </th>
                <Head icon={<Mark provider="openai" size={14} working={report.working.openai > 0} />}>ChatGPT</Head>
                <Head icon={<Mark provider="anthropic" size={14} working={report.working.anthropic > 0} />}>Claude</Head>
                <Head icon={<Logo size={14} />}>Insieme</Head>
              </tr>
            </thead>
            <tbody>
              <Line label="Totale" values={[tokensOf(use.openai), tokensOf(use.anthropic), tokensOf(both)]} strong />
              {parts.map(({ label, of }) => (
                <Line key={label} label={label} values={[of(use.openai), of(use.anthropic), of(both)]} />
              ))}
            </tbody>
            {areas.length > 0 && (
              <tbody>
                <tr>
                  <th colSpan={4} className="pt-6 pb-2 text-left font-medium text-muted">
                    Dove
                  </th>
                </tr>
                {areas.map(({ id, label }) => (
                  <Line key={id} label={label} values={[area('openai', id), area('anthropic', id), area('openai', id) + area('anthropic', id)]} />
                ))}
              </tbody>
            )}
          </table>
        </div>

        <div className="space-y-2 text-[15px] text-muted">
          <p>
            <strong className="font-semibold text-text">Riletti</strong> sono i token già inviati poco prima, come la conversazione o i file di un
            progetto: i modelli li ripassano a ogni passaggio, quindi in Code sono spesso la parte più grande. Pesano poco: di listino
            costano da 10 a 20 volte meno di quelli nuovi.
          </p>
          <p>
            Claude si aggiorna mentre scrive. ChatGPT si aggiorna a ogni passaggio in Code, alla fine di ogni risposta in Chat e con i bot. Sono
            contati solo i token usati da Council, non quelli delle app di ChatGPT e Claude o di Code nel cloud.
          </p>
        </div>
      </div>
    </Dialog>
  );
}

function PlanDetail({ provider, use }: { provider: Provider; use: PlanUse }) {
  return (
    <div>
      <h3 className="flex items-center gap-2 text-[17px] font-semibold">
        <Mark provider={provider} size={16} /> Abbonamento {PROVIDER_NAME[provider]}
      </h3>
      {use.limits.length > 0 && (
        <ul className="mt-3 space-y-4">
          {use.limits.map((l) => (
            <LimitRow key={l.id} provider={provider} limit={l} />
          ))}
        </ul>
      )}
      {!use.limits.length && (
        <p className="mt-2 text-[15px] text-muted">
          {use.failed
            ? `${PROVIDER_NAME[provider]} non comunica quanto hai usato. Council riprova da solo tra qualche minuto.`
            : use.at
              ? 'Nessun limite in corso.'
              : 'Sto leggendo quanto hai usato…'}
        </p>
      )}
      {use.limits.length > 0 && use.failed && use.at && (
        <p className="mt-2 text-sm text-muted">Ultimo dato: {whenLabel(use.at)}. La lettura più recente non è riuscita.</p>
      )}
    </div>
  );
}

function LimitRow({ provider, limit: l }: { provider: Provider; limit: PlanLimit }) {
  const used = Math.min(100, l.used);
  const council = Math.min(l.council, used);
  return (
    <li className="text-[15px]">
      <span className="flex items-baseline justify-between gap-3">
        <span>{l.label}</span>
        <span className={cx('font-semibold', l.used >= HIGH && 'text-danger')}>{formatPercent(l.used)} usato</span>
      </span>
      <span className="my-1.5 flex h-2 overflow-hidden rounded-full bg-fill-strong" aria-hidden>
        <span className={cx('opacity-45 transition-[width] duration-600 ease-spring', FILL[provider])} style={{ width: `${used - council}%` }} />
        <span className={cx('transition-[width] duration-600 ease-spring', FILL[provider])} style={{ width: `${council}%` }} />
      </span>
      <span className="flex flex-wrap justify-between gap-x-3 text-sm text-muted">
        <span>{council > 0 ? `Circa ${formatPercent(council)} da Council` : 'Da Council: ancora niente di misurabile'}</span>
        {l.resetsAt && <span>Si azzera {whenLabel(l.resetsAt)}</span>}
      </span>
    </li>
  );
}

function Head({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <th className="pl-3">
      <span className="inline-flex items-center gap-1.5">
        {icon} {children}
      </span>
    </th>
  );
}

function Line({ label, values, strong }: { label: string; values: number[]; strong?: boolean }) {
  return (
    <tr className={cx('border-t border-line [&>*]:py-2', strong && 'font-semibold')}>
      <th className={cx('text-left', !strong && 'font-normal text-muted')}>{label}</th>
      {values.map((v, i) => (
        <td key={i} className="pl-3 whitespace-nowrap">
          {formatInt(v)}
        </td>
      ))}
    </tr>
  );
}
