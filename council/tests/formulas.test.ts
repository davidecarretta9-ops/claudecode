import { expect, it } from 'vitest';
import { formulas } from '@/lib/formulas';

it('riconosce le formule comunque siano scritte', () => {
  expect(formulas('Vale \\(x^2\\) e $a_1$.')).toBe('Vale $$x^2$$ e $$a_1$$.');
  expect(formulas('Ecco:\n\\[\nE = mc^2\n\\]\nfine')).toBe('Ecco:\n$$\nE = mc^2\n$$\nfine');
  expect(formulas('$$y$$')).toBe('$$y$$');
});

it('lascia stare prezzi e codice', () => {
  for (const s of ['Da $5 a $10.', 'Costa 3$ o 4$', '`echo $HOME_x $a_1$`', '```sh\necho "$a_b$"\n\\(x\\)\n```\nok $5', '```\n$a_1$ in arrivo'])
    expect(formulas(s)).toBe(s);
  expect(formulas('`$a_1$` e $a_1$')).toBe('`$a_1$` e $$a_1$$');
});
