import { test, describe } from 'node:test';
import assert from 'node:assert';
import { renderPromoText, matchPercentOf, isDepositMatch } from './promoText.js';
import { setActiveCurrency, resetActiveCurrency } from './money.js';

describe('renderPromoText', () => {
  test('replaces {amount} with the amount in the active currency', () => {
    setActiveCurrency({ code: 'USD', symbol: '$', locale: 'en-US' });
    try {
      const out = renderPromoText('Up to {amount}!', { amount: 1000 });
      assert.match(out, /\$1,000\.00/);
      assert.doesNotMatch(out, /₺/);
    } finally { resetActiveCurrency(); }
  });
  test('replaces {percent} with the match share, default 100', () => {
    assert.equal(renderPromoText('%{percent} bonus', { type: 'welcome' }, String), '%100 bonus');
    assert.equal(renderPromoText('%{percent} bonus', { type: 'welcome', matchPercent: 50 }, String), '%50 bonus');
  });
  test('every placeholder occurrence is replaced; text without placeholders is unchanged', () => {
    assert.equal(renderPromoText('{amount}/{amount}', { amount: 5 }, (n) => `#${n}`), '#5/#5');
    assert.equal(renderPromoText('plain', { amount: 5 }), 'plain');
    assert.equal(renderPromoText(undefined, { amount: 5 }), '');
  });
});

describe('promo helpers', () => {
  test('only welcome is a deposit match', () => {
    assert.equal(isDepositMatch({ type: 'welcome' }), true);
    assert.equal(isDepositMatch({ type: 'trial' }), false);
  });
  test('matchPercentOf falls back to 100', () => {
    assert.equal(matchPercentOf({}), 100);
    assert.equal(matchPercentOf({ matchPercent: 0 }), 100);
    assert.equal(matchPercentOf({ matchPercent: 150 }), 150);
  });
});
