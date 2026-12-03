/**
 * Operator promo cards under the last landing row.
 *
 * Core ships no cards. An operator adds them without touching core by placing
 * images and a manifest at `PROMO_CARDS_MANIFEST` (under `client/public/`):
 *
 *   { "cards": [ { "id": "welcome", "image": "/images/promo-cards/welcome.webp",
 *                  "alt": "Welcome bonus", "to": "/promotions" } ] }
 *
 * No manifest (404) or no valid card renders nothing. The files live under
 * `images/`, which the service worker does not precache.
 */
export const PROMO_CARDS_MANIFEST = '/images/promo-cards/cards.json';
export const MAX_PROMO_CARDS = 4;

// Same-origin absolute paths only: a manifest must not turn a card into a
// link or image on another site.
const isLocalPath = (v) => typeof v === 'string' && v.startsWith('/') && !v.startsWith('//');

/** Valid cards from a parsed manifest, in manifest order; never throws. */
export function parsePromoCards(manifest) {
  const list = Array.isArray(manifest?.cards) ? manifest.cards : [];
  const seen = new Set();
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== 'object' || !isLocalPath(c.image)) continue;
    const id = typeof c.id === 'string' && c.id ? c.id : c.image;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      image: c.image,
      alt: typeof c.alt === 'string' ? c.alt : '',
      to: isLocalPath(c.to) ? c.to : null,
    });
    if (out.length === MAX_PROMO_CARDS) break;
  }
  return out;
}
