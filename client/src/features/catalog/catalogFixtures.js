/**
 * DEMO ADAPTER DATA — not a backend response.
 *
 * The open-source core has no catalog endpoint: the provider catalog
 * (/api/igames, add-on "casino-content") and the in-house games
 * (/api/inhouse-provider, add-on "inhouse-games") are commercial add-ons that
 * are not part of this repository (see docs/API-MAP.md). These fixtures list
 * the in-house titles that the core already knows about (client routes
 * /games/<id> in App.jsx and the i18n titles games.<id>.title) so the catalog
 * UI can be exercised.
 *
 * Nothing here claims a title is playable: availability is computed at run
 * time from the real GET /api/modules answer. No images, no provider assets,
 * no external URLs. Deterministic: same order every run.
 */
export const CATALOG_CATEGORIES = Object.freeze(['instant', 'table', 'cards', 'numbers', 'wheel']);

export const CATEGORY_ICONS = Object.freeze({
  instant: 'bolt',
  table: 'casino',
  cards: 'style',
  numbers: 'calculate',
  wheel: 'donut_small',
});

const item = (id, category) => Object.freeze({
  slug: id,
  titleKey: `games.${id}.title`,
  category,
  moduleId: 'inhouse-games',
  route: `/games/${id}`,
  source: 'demo-fixture',
});

export const CATALOG_FIXTURES = Object.freeze([
  item('crash', 'instant'),
  item('limbo', 'instant'),
  item('dice', 'instant'),
  item('coinflip', 'instant'),
  item('plinko', 'instant'),
  item('roulette', 'table'),
  item('blackjack', 'table'),
  item('baccarat', 'table'),
  item('dragontiger', 'table'),
  item('hilo', 'cards'),
  item('videopoker', 'cards'),
  item('keno', 'numbers'),
  item('mines', 'numbers'),
  item('crazywheel', 'wheel'),
  item('kingofmoney', 'wheel'),
]);
