/**
 * Operator promo cards on the landing page.
 *
 * Core ships no cards. An operator adds them without touching core by placing
 * images and a manifest at `PROMO_CARDS_MANIFEST` (under `client/public/`):
 *
 *   { "cards": [ { "id": "welcome", "image": "/images/promo-cards/welcome.webp",
 *                  "alt": "Welcome bonus", "to": "/promotions",
 *                  "slot": "end", "width": 1200, "height": 686 } ] }
 *
 * `slot` picks where the card appears (see `PROMO_CARD_SLOTS`); a card without
 * one goes to `end`, under the last landing row. `width`/`height` are the
 * image's pixel size: cards are laid out in pairs at one height, each as wide
 * as its own aspect ratio, so images of different shapes are never cropped.
 * Without them a card is taken as 7:4.
 *
 * No manifest (404) or no valid card renders nothing. The files live under
 * `images/`, which the service worker does not precache.
 */
export const PROMO_CARDS_MANIFEST = '/images/promo-cards/cards.json';
export const MAX_PROMO_CARDS = 4;

/** Places on the landing page that show promo cards. */
export const PROMO_CARD_SLOTS = Object.freeze({
  /** Under the "Popular casino games" row (hidden with that row). */
  AFTER_POPULAR_CASINO: 'after-popular-casino',
  /** Under the last landing row. */
  END: 'end',
});
const SLOT_VALUES = new Set(Object.values(PROMO_CARD_SLOTS));

const DEFAULT_WIDTH = 1792;
const DEFAULT_HEIGHT = 1024;

// Same-origin absolute paths only: a manifest must not turn a card into a
// link or image on another site.
const isLocalPath = (v) => typeof v === 'string' && v.startsWith('/') && !v.startsWith('//');
const isSize = (v) => Number.isInteger(v) && v > 0 && v <= 10000;

/**
 * Valid cards for one slot from a parsed manifest, in manifest order, at most
 * `MAX_PROMO_CARDS`; never throws. A card naming an unknown slot is dropped.
 */
export function parsePromoCards(manifest, slot = PROMO_CARD_SLOTS.END) {
  const list = Array.isArray(manifest?.cards) ? manifest.cards : [];
  const seen = new Set();
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== 'object' || !isLocalPath(c.image)) continue;
    const cardSlot = c.slot === undefined ? PROMO_CARD_SLOTS.END : c.slot;
    if (!SLOT_VALUES.has(cardSlot) || cardSlot !== slot) continue;
    const id = typeof c.id === 'string' && c.id ? c.id : c.image;
    if (seen.has(id)) continue;
    seen.add(id);
    const sized = isSize(c.width) && isSize(c.height);
    out.push({
      id,
      image: c.image,
      alt: typeof c.alt === 'string' ? c.alt : '',
      to: isLocalPath(c.to) ? c.to : null,
      width: sized ? c.width : DEFAULT_WIDTH,
      height: sized ? c.height : DEFAULT_HEIGHT,
    });
    if (out.length === MAX_PROMO_CARDS) break;
  }
  return out;
}

/**
 * Cards in rows of two. Each row's `columns` is a grid-template-columns value
 * whose fractions are the cards' aspect ratios, so both cards in a row get the
 * same height. A lone last card takes half the row, like a pair of 7:4 cards.
 */
export function promoCardRows(cards) {
  const rows = [];
  for (let i = 0; i < cards.length; i += 2) {
    const pair = cards.slice(i, i + 2);
    const columns = pair.length === 2
      ? pair.map(c => `minmax(0, ${+(c.width / c.height).toFixed(4)}fr)`).join(' ')
      : 'minmax(0, 1fr) minmax(0, 1fr)';
    rows.push({ cards: pair, columns });
  }
  return rows;
}
