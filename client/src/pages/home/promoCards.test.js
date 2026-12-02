import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePromoCards, MAX_PROMO_CARDS } from './promoCards.js';

test('no manifest or no cards gives an empty list', () => {
  assert.deepEqual(parsePromoCards(null), []);
  assert.deepEqual(parsePromoCards({}), []);
  assert.deepEqual(parsePromoCards({ cards: 'x' }), []);
});

test('valid cards keep manifest order and fields', () => {
  const cards = parsePromoCards({ cards: [
    { id: 'welcome', image: '/images/promo-cards/a.webp', alt: 'Welcome', to: '/promotions' },
    { id: 'trial', image: '/images/promo-cards/b.webp', alt: 'Trial', to: '/register' },
  ] });
  assert.deepEqual(cards.map(c => c.id), ['welcome', 'trial']);
  assert.equal(cards[0].to, '/promotions');
});

test('off-site images and links are refused', () => {
  const cards = parsePromoCards({ cards: [
    { id: 'a', image: 'https://evil.example/a.png' },
    { id: 'b', image: '//evil.example/b.png' },
    { id: 'c', image: '/images/c.webp', to: 'https://evil.example' },
  ] });
  assert.deepEqual(cards, [{ id: 'c', image: '/images/c.webp', alt: '', to: null }]);
});

test('duplicates are dropped and the list is capped', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `p${i % 6}`, image: `/images/${i}.webp` }));
  const cards = parsePromoCards({ cards: many });
  assert.equal(cards.length, MAX_PROMO_CARDS);
  assert.equal(new Set(cards.map(c => c.id)).size, cards.length);
});
