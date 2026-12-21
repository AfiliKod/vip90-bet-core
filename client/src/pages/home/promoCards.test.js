import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePromoCards, promoCardRows, MAX_PROMO_CARDS, PROMO_CARD_SLOTS } from './promoCards.js';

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
  assert.deepEqual(cards, [{ id: 'c', image: '/images/c.webp', alt: '', to: null, width: 1792, height: 1024 }]);
});

test('duplicates are dropped and the list is capped', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `p${i % 6}`, image: `/images/${i}.webp` }));
  const cards = parsePromoCards({ cards: many });
  assert.equal(cards.length, MAX_PROMO_CARDS);
  assert.equal(new Set(cards.map(c => c.id)).size, cards.length);
});

test('cards without a slot go to the end slot; each slot gets only its own cards', () => {
  const manifest = { cards: [
    { id: 'trial', image: '/t.webp', slot: 'after-popular-casino' },
    { id: 'casino', image: '/c.webp', slot: 'end' },
    { id: 'old', image: '/o.webp' },
    { id: 'sports', image: '/s.webp', slot: 'after-popular-casino' },
    { id: 'nowhere', image: '/n.webp', slot: 'sidebar' },
  ] };
  assert.deepEqual(parsePromoCards(manifest, PROMO_CARD_SLOTS.AFTER_POPULAR_CASINO).map(c => c.id), ['trial', 'sports']);
  assert.deepEqual(parsePromoCards(manifest).map(c => c.id), ['casino', 'old']);
  assert.deepEqual(parsePromoCards(manifest, 'sidebar'), []);
});

test('image size is kept when valid, otherwise 7:4', () => {
  const [a, b, c] = parsePromoCards({ cards: [
    { id: 'a', image: '/a.webp', width: 1500, height: 500 },
    { id: 'b', image: '/b.webp', width: 1500 },
    { id: 'c', image: '/c.webp', width: -1, height: 'x' },
  ] });
  assert.deepEqual([a.width, a.height], [1500, 500]);
  assert.deepEqual([b.width, b.height], [1792, 1024]);
  assert.deepEqual([c.width, c.height], [1792, 1024]);
});

test('rows pair cards with columns proportional to their aspect ratios', () => {
  const rows = promoCardRows([
    { id: 'trial', width: 1200, height: 686 },
    { id: 'sports', width: 1500, height: 500 },
    { id: 'lone', width: 1792, height: 1024 },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].cards.map(c => c.id), ['trial', 'sports']);
  assert.equal(rows[0].columns, 'minmax(0, 1.7493fr) minmax(0, 3fr)');
  assert.equal(rows[1].columns, 'minmax(0, 1fr) minmax(0, 1fr)');
  assert.deepEqual(promoCardRows([]), []);
});
