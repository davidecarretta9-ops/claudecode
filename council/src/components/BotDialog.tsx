'use client';

import { ChevronDown, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  DAYS,
  describeSchedule,
  HOURS,
  MAX_INSTRUCTIONS,
  MAX_MEMORY,
  SEARCH_PRICE,
  SHAPES,
  botTeam,
  soloBot,
  spentNow,
  whenLabel,
  type BotConfig,
  type BotSummary,
  type Schedule,
} from '@/lib/bots';
import { effortsFor, fitEffort, otherProvider, PROVIDER_NAME, PROVIDERS } from '@/lib/catalog';
import { errorText } from '@/lib/api';
import { formatCost } from '@/lib/format';
import type { Effort, Provider, User } from '@/lib/types';
import { BotFace } from './BotFace';
import { EYES } from '@/lib/look';
import { canPropose } from '@/lib/plan';
import { MissingNotice } from './Access';
import { Group, ModelFields, Segmented } from './form';
import { ColorPicker, ScenePicker } from './look-fields';
import { Button, cx, Dialog, ErrorText, IconButton, Mark, Switch } from './ui';

/** Punto di partenza: i bot lavorano spesso, quindi si propone il modello che bilancia qualità e costo. */
const START_MODEL: Record<Provider, string> = { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-6' };

type Template = { label: string } & Pick<BotConfig, 'name' | 'shape' | 'instructions' | 'web' | 'schedule'>;
const TEMPLATES: Template[] = [
  {
    label: 'Rassegna del mattino',
    name: 'Gazzetta',
    shape: 'quadro',
    instructions:
      'Ogni mattina preparami una rassegna breve su [i temi che segui]. Al massimo 5 notizie delle ultime 24 ore, una riga ciascuna con il link. Se un giorno non c’è niente di importante, scrivimelo in una riga.',
    web: true,
    schedule: { kind: 'weekdays', time: '08:10' },
  },
  {
    label: 'Tieni d’occhio qualcosa',
    name: 'Vedetta',
    shape: 'goccia',
    instructions:
      'Tieni d’occhio [un prodotto, un sito, un argomento]. Scrivimi solo quando succede qualcosa di importante: un cambio di prezzo, una data, un annuncio. Dimmi cosa è cambiato rispetto a prima.',
    web: true,
    schedule: { kind: 'hours', every: 6 },
  },
  {
    label: 'Promemoria',
    name: 'Memo',
    shape: 'arco',
    instructions:
      'Aiutami a ricordare impegni e scadenze. Quando te ne parlo, imposta un promemoria e scrivimi all’ora giusta. Se manca il giorno o l’ora, chiedimelo.',
    web: false,
    schedule: { kind: 'manual' },
  },
  {
    label: 'Compagno di studio',
    name: 'Tutor',
    shape: 'fiore',
    instructions:
      'Aiutami a imparare [la materia]. Ogni giorno mandami una domanda breve, più difficile se rispondo bene. Correggi le mie risposte e segnati dove sbaglio, per tornarci sopra.',
    web: false,
    schedule: { kind: 'daily', time: '18:20' },
  },
];

const newPartner = (writer: Provider): NonNullable<BotConfig['partner']> => ({
  model: START_MODEL[otherProvider(writer)],
  effort: 'medium',
});

/** Se si possono usare entrambi si parte con ChatGPT e Claude insieme. */
export function blankBot(user: User): BotConfig {
  const provider = PROVIDERS.find((p) => canPropose(user, p)) ?? 'openai';
  return {
    name: '',
    shape: 'disco',
    instructions: '',
    provider,
    model: START_MODEL[provider],
    effort: 'medium',
    partner: PROVIDERS.every((p) => canPropose(user, p)) ? newPartner(provider) : undefined,
    web: true,
    schedule: { kind: 'daily', time: '08:10' },
    monthlyLimit: 5,
  };
}

const KINDS: { id: Schedule['kind']; label: string }[] = [
  { id: 'manual', label: 'Solo quando glielo chiedo' },
  { id: 'hours', label: 'Ogni tot ore' },
  { id: 'daily', label: 'Ogni giorno' },
  { id: 'weekdays', label: 'Dal lunedì al venerdì' },
  { id: 'weekly', label: 'Una volta alla settimana' },
];

export interface BotPatch {
  config: BotConfig;
  memory?: string;
  active?: boolean;
  removeReminders?: string[];
}

/** Crea o modifica un bot. */
export function BotDialog({
  bot,
  user,
  onSave,
  onDelete,
  onClose,
}: {
  /** Assente quando se ne crea uno nuovo. */
  bot?: BotSummary;
  user: User;
  onSave: (patch: BotPatch) => Promise<void>;
  onDelete: () => void;
  onClose: () => void;
}) {
  // Il bot può aggiornare i suoi appunti mentre la finestra è aperta: si salva solo ciò che l'utente ha toccato.
  const [opened] = useState(bot);
  const [c, setConfig] = useState<BotConfig>(bot ?? blankBot(user));
  const set = (patch: Partial<BotConfig>) => {
    setError('');
    setConfig((x) => ({ ...x, ...patch }));
  };
  /** Modello e sforzo di uno dei due. Ogni modello ha i suoi livelli di sforzo. */
  function tune(p: Provider, patch: { model?: string; effort?: Effort }) {
    const { model, effort } = { ...soloBot(c, p), ...patch };
    const next = { model, effort: fitEffort(effortsFor(p, model), effort) };
    set(p === c.provider ? next : { partner: next });
  }
  const crew = c.partner ? 'both' : c.provider;
  function setCrew(id: string) {
    if (id === crew) return;
    if (id === 'both') return set({ partner: newPartner(c.provider) });
    const p = id as Provider;
    const { model, effort } = c.partner || p === c.provider ? soloBot(c, p) : { model: START_MODEL[p], effort: c.effort };
    set({ provider: p, model, effort: fitEffort(effortsFor(p, model), effort), partner: undefined });
  }
  /** Chi scriveva passa al controllo, e viceversa. */
  const setWriter = (id: string) =>
    c.partner && id !== c.provider && set({ provider: id as Provider, ...c.partner, partner: { model: c.model, effort: c.effort } });
  const [limit, setLimit] = useState(String(c.monthlyLimit).replace('.', ','));
  const [memory, setMemory] = useState(bot?.memory ?? '');
  const [active, setActive] = useState(bot?.active ?? true);
  const [gone, setGone] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const team = botTeam(c);
  const plan = user.source === 'plan';
  const reminders = bot?.reminders.filter((r) => !gone.includes(r.id)) ?? [];

  function use(t: Template) {
    const { label: _label, ...patch } = t;
    set(patch);
    // Si seleziona la parte da completare, così basta scriverci sopra.
    const start = t.instructions.indexOf('[');
    const end = t.instructions.indexOf(']') + 1;
    if (start >= 0) {
      requestAnimationFrame(() => {
        area.current?.focus();
        area.current?.setSelectionRange(start, end);
      });
    }
  }

  function setKind(kind: Schedule['kind']) {
    const time = 'time' in c.schedule ? c.schedule.time : '08:10';
    set({
      schedule:
        kind === 'manual'
          ? { kind }
          : kind === 'hours'
            ? { kind, every: 6 }
            : kind === 'weekly'
              ? { kind, day: 1, time }
              : { kind, time },
    });
  }

  async function save() {
    setError('');
    if (/\[[^\]]+\]/.test(c.instructions) && !bot) {
      setError('Completa la parte tra parentesi quadre nell’incarico.');
      return;
    }
    setBusy(true);
    try {
      await onSave({
        config: { ...c, monthlyLimit: Number(limit.replace(',', '.')) },
        ...(opened && memory !== opened.memory && { memory }),
        ...(opened && active !== opened.active && { active }),
        ...(gone.length && { removeReminders: gone }),
      });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={bot ? 'Modifica bot' : 'Nuovo bot'}
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <div className="mr-auto flex min-w-0 flex-1 items-center">
            <ErrorText>{error}</ErrorText>
          </div>
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {bot ? 'Salva modifiche' : 'Crea bot'}
          </Button>
        </>
      }
    >
      <div className="space-y-7">
        {!bot && (
          <div>
            <p className="text-muted">
              Un bot lavora in background, ricorda quello che gli dici e ti scrive lui quando serve.
            </p>
            <h3 className="mt-5 mb-2.5 text-[15px] font-medium text-muted">Parti da un’idea</h3>
            <div className="flex flex-wrap gap-2">
              {TEMPLATES.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => use(t)}
                  className="press chip flex items-center gap-2 rounded-full py-2 pr-4 pl-2.5 text-[15px]"
                >
                  <BotFace bot={{ ...c, shape: t.shape }} size={22} /> {t.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {bot?.problem && (
          <p className="rounded-2xl bg-danger/12 px-4 py-3 text-[15px] ring-1 ring-danger/45 ring-inset">
            {bot.problem} Poi riattivalo.
          </p>
        )}

        <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
          <label className="block min-w-52 flex-1 space-y-2">
            <span className="block text-[17px] font-semibold">Nome</span>
            <input value={c.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} className="field" />
          </label>
          <fieldset>
            <legend className="sr-only">Forma</legend>
            <div className="flex gap-1">
              {SHAPES.map((s) => (
                <label
                  key={s}
                  className={cx(
                    'press grid size-12 place-items-center rounded-2xl has-focus-visible:outline-2',
                    c.shape === s && 'bg-fill-strong ring-[1.5px] ring-white/55 ring-inset',
                  )}
                >
                  <input
                    type="radio"
                    name="shape"
                    aria-label={s}
                    className="sr-only"
                    checked={c.shape === s}
                    onChange={() => set({ shape: s })}
                  />
                  <BotFace bot={{ ...c, shape: s }} size={30} asleep={!active} />
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <details className="group pane overflow-hidden rounded-[20px]">
          <summary className="press flex min-h-14 cursor-pointer list-none items-center gap-3.5 rounded-[20px] px-4 py-2.5 [&::-webkit-details-marker]:hidden">
            <BotFace bot={c} size={34} />
            <span className="flex-1">
              <span className="block font-medium">Personalizza</span>
              <span className="block text-sm text-muted">Occhi, colore e ambiente della chat</span>
            </span>
            <ChevronDown size={18} className="shrink-0 text-faint transition-[rotate] duration-300 group-open:rotate-180" />
          </summary>
          <div className="space-y-6 border-t border-line px-4 pt-4 pb-4">
            <Group title="Occhi">
              <div className="flex flex-wrap gap-1">
                {EYES.map((e) => (
                  <label
                    key={e}
                    className={cx(
                      'press grid size-12 place-items-center rounded-2xl has-focus-visible:outline-2',
                      (c.eyes ?? 'tondi') === e && 'bg-fill-strong ring-[1.5px] ring-white/55 ring-inset',
                    )}
                  >
                    <input
                      type="radio"
                      name="eyes"
                      aria-label={e}
                      className="sr-only"
                      checked={(c.eyes ?? 'tondi') === e}
                      onChange={() => set({ eyes: e })}
                    />
                    <BotFace bot={{ ...c, eyes: e }} size={32} />
                  </label>
                ))}
              </div>
            </Group>
            <Group title="Colore">
              <ColorPicker
                label="Colore del bot"
                value={c.color}
                onChange={(color) => set({ color })}
                auto={{
                  label: 'Come chi lo guida',
                  background: c.partner
                    ? 'linear-gradient(90deg, var(--color-gpt) 50%, var(--color-claude) 50%)'
                    : `var(--color-${c.provider === 'openai' ? 'gpt' : 'claude'})`,
                }}
              />
            </Group>
            <Group title="Ambiente della sua chat">
              <ScenePicker
                look={user.look}
                value={c.scene ?? null}
                onChange={(scene) => set({ scene: scene ?? undefined })}
                same={{ label: 'Come l’app', scene: user.look.scene }}
              />
            </Group>
          </div>
        </details>

        <label className="block space-y-2">
          <span className="block text-[17px] font-semibold">Cosa deve fare</span>
          <textarea
            ref={area}
            rows={5}
            value={c.instructions}
            maxLength={MAX_INSTRUCTIONS}
            onChange={(e) => set({ instructions: e.target.value })}
            placeholder="Spiegalo come faresti a una persona: cosa seguire, quando avvisarti, cosa ignorare."
            className="field h-auto resize-y py-3 leading-relaxed"
          />
        </label>

        <Group title="Quando controlla da solo">
          <div className="flex flex-wrap gap-3">
            <select
              aria-label="Frequenza"
              value={c.schedule.kind}
              onChange={(e) => setKind(e.target.value as Schedule['kind'])}
              className="field min-w-56 flex-1"
            >
              {KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
            {c.schedule.kind === 'hours' && (
              <select
                aria-label="Ogni quante ore"
                value={c.schedule.every}
                onChange={(e) => set({ schedule: { kind: 'hours', every: Number(e.target.value) } })}
                className="field w-40"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {describeSchedule({ kind: 'hours', every: h })}
                  </option>
                ))}
              </select>
            )}
            {c.schedule.kind === 'weekly' && (
              <select
                aria-label="Giorno"
                value={c.schedule.day}
                onChange={(e) => c.schedule.kind === 'weekly' && set({ schedule: { ...c.schedule, day: Number(e.target.value) } })}
                className="field w-40"
              >
                {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                  <option key={d} value={d}>
                    {DAYS[d]}
                  </option>
                ))}
              </select>
            )}
            {'time' in c.schedule && (
              <input
                type="time"
                aria-label="Ora"
                value={c.schedule.time}
                onChange={(e) => 'time' in c.schedule && set({ schedule: { ...c.schedule, time: e.target.value } })}
                className="field w-36"
              />
            )}
          </div>
          <p className="mt-2 text-sm text-muted">
            Lavora solo mentre il server di Council è acceso. Se era spento, recupera appena riparte.
          </p>
        </Group>

        <Switch
          label="Cerca sul web"
          hint={`Per notizie, prezzi e tutto ciò che cambia.${plan ? '' : ` Ogni ricerca costa circa ${SEARCH_PRICE.toLocaleString('it-IT')} $, più il testo letto.`}`}
          checked={c.web}
          onChange={(web) => set({ web })}
        />

        <Group title="Chi lo guida">
          <Segmented
            value={crew}
            onChange={setCrew}
            options={[{ id: 'both', label: 'Insieme' }, ...PROVIDERS.map((p) => ({ id: p, label: PROVIDER_NAME[p] }))]}
          />
          {c.partner && (
            <p className="mt-2.5 text-[15px] text-muted">
              ChatGPT e Claude preparano ognuno la sua risposta, uno scrive quella finale e l’altro la controlla. Sono da 2 a 5
              interventi invece di uno, quindi {plan ? 'consuma prima il limite degli abbonamenti' : 'costa di più'}.
            </p>
          )}
          <MissingNotice user={user} team={team} className="mt-3" />
          {!c.partner && (
            <div className="mt-3">
              <Fields provider={c.provider} config={c} onChange={tune} prices={!plan} />
            </div>
          )}
        </Group>

        {c.partner && (
          <>
            <Group title="Chi scrive la risposta finale">
              <Segmented
                value={c.provider}
                onChange={setWriter}
                options={PROVIDERS.map((p) => ({ id: p, label: PROVIDER_NAME[p] }))}
              />
            </Group>
            {PROVIDERS.map((p) => (
              <Group
                key={p}
                title={
                  <span className="flex items-center gap-2.5">
                    <Mark provider={p} size={16} /> {PROVIDER_NAME[p]}
                  </span>
                }
              >
                <Fields provider={p} config={c} onChange={tune} prices={!plan} />
              </Group>
            ))}
          </>
        )}

        {/* Con gli abbonamenti non c'è una spesa da limitare. */}
        {!plan && (
          <div>
            <label className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <span className="text-[17px] font-semibold">Limite di spesa al mese</span>
              <span className="flex items-center gap-2">
                <input
                  inputMode="decimal"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  className="field w-28 text-right tabular-nums"
                />
                $
              </span>
            </label>
            <p className="mt-1.5 text-sm text-muted">
              {bot && `Questo mese ha speso circa ${formatCost(spentNow(bot))}. `}
              Raggiunto il limite si ferma fino al mese dopo. È una stima: l’ultimo lavoro può superarlo di poco.
            </p>
          </div>
        )}

        {bot && (
          <>
            {reminders.length > 0 && (
              <Group title="Promemoria in attesa">
                <ul className="divide-y divide-line">
                  {reminders.map((r) => (
                    <li key={r.id} className="flex items-center gap-3 py-2">
                      <span className="flex-1">
                        {r.text}
                        <span className="block text-sm text-muted">{whenLabel(r.at)}</span>
                      </span>
                      <IconButton label={`Togli il promemoria “${r.text}”`} onClick={() => setGone([...gone, r.id])}>
                        <Trash2 size={16} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              </Group>
            )}
            <label className="block space-y-2">
              <span className="block text-[17px] font-semibold">Appunti</span>
              <textarea
                rows={5}
                value={memory}
                maxLength={MAX_MEMORY}
                onChange={(e) => setMemory(e.target.value)}
                placeholder="Qui il bot si segna cosa ricordare."
                className="field h-auto resize-y py-3 leading-relaxed"
              />
              <span className="block text-sm text-muted">
                Li scrive il bot. Puoi correggerli o cancellare ciò che non vuoi che ricordi.
              </span>
            </label>
            <Switch
              label="Attivo"
              hint="In pausa non fa controlli e non manda promemoria, ma risponde se gli scrivi."
              checked={active}
              onChange={setActive}
            />
            <Button variant="danger" onClick={onDelete}>
              <Trash2 size={16} /> Elimina bot
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}

function Fields({
  provider,
  config,
  onChange,
  prices,
}: {
  provider: Provider;
  config: BotConfig;
  onChange: (p: Provider, patch: { model?: string; effort?: Effort }) => void;
  prices: boolean;
}) {
  const { model, effort } = soloBot(config, provider);
  return (
    <ModelFields
      provider={provider}
      model={model}
      effort={effort}
      efforts={effortsFor(provider, model)}
      onChange={(patch) => onChange(provider, patch)}
      prices={prices}
    />
  );
}
