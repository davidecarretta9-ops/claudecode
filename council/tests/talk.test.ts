import { expect, it } from 'vitest';
import { quoted } from '@/components/Roundtable';
import type { Provider, Step, StepRole } from '@/lib/types';

const step = (provider: Provider, role: StepRole, text = 'x') => ({ id: provider + role, provider, role, text }) as Step;

it('cita il messaggio a cui risponde solo se non è quello appena sopra', () => {
  const debate = [step('openai', 'analysis'), step('anthropic', 'analysis'), step('openai', 'critique'), step('anthropic', 'critique')];
  expect(debate.map((_, i) => quoted(debate, i)?.id)).toEqual([undefined, undefined, undefined, 'openaianalysis']);
  const shared = [step('anthropic', 'split'), step('openai', 'agree'), step('openai', 'part'), step('anthropic', 'part'), step('anthropic', 'check')];
  expect(shared.map((_, i) => quoted(shared, i)?.id)).toEqual([undefined, undefined, undefined, undefined, 'openaipart']);
  // Chi non ha scritto nulla non si cita.
  expect(quoted([step('openai', 'part', ''), step('anthropic', 'part'), step('anthropic', 'check')], 2)).toBeUndefined();
});
