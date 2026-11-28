// client/src/utils/custodialFeatures.js
//
// Admin features that only work in custodial mode, keyed by the API prefixes
// their screens call. In non-custodial mode the server answers 410
// CUSTODIAL_DISABLED for every prefix in CUSTODIAL_PREFIXES
// (server/src/middleware/custodialDisabled.js) and sends that same list to the
// client as `disabledApiPrefixes` (GET /api/modules). A feature is hidden when
// any of its prefixes falls under a disabled one, so the client never keeps
// its own copy of the custodial list. custodialFeatures.test.js checks that
// every prefix here is covered by CUSTODIAL_PREFIXES.
//
// Pure module (no imports): the admin nav config and node tests use it.

export const CUSTODIAL_FEATURES = {
  // Casino aggregator: /admin/igames (agent, RTP, showcase, bonus/free rounds),
  // Analytics live status, Modules → Casino content card.
  igames: Object.freeze(['/api/admin/igames', '/api/igames']),
  // Finance → Wallet: bank requests, crypto deposits/withdrawals, Slikair.
  wallet: Object.freeze(['/api/bank', '/api/crypto', '/api/slikair']),
  // Modules → Crypto payment card (reads /api/crypto/settings).
  cryptoPayment: Object.freeze(['/api/crypto']),
  // Modules → Slikair payment card.
  slikairPayment: Object.freeze(['/api/slikair']),
};

/** True when `apiPath` is `prefix` itself or a path below it (same rule as Express `app.use(prefix)`). */
export function underPrefix(apiPath, prefix) {
  const path = apiPath.toLowerCase();
  const base = prefix.toLowerCase().replace(/\/$/, '');
  return path === base || path.startsWith(`${base}/`);
}

/**
 * True when the feature (a CUSTODIAL_FEATURES key, or an array of API
 * prefixes) is unavailable given the server's disabled prefix list.
 * Unknown feature or empty list → false (custodial: nothing hidden).
 */
export function isFeatureDisabled(feature, disabledApiPrefixes) {
  const prefixes = Array.isArray(feature) ? feature : CUSTODIAL_FEATURES[feature];
  if (!prefixes || !Array.isArray(disabledApiPrefixes) || disabledApiPrefixes.length === 0) return false;
  return prefixes.some(p => disabledApiPrefixes.some(d => underPrefix(p, d)));
}

/** Register additional feature keys before the first app render. */
export function registerCustodialFeatures(features) {
  for (const [key, prefixes] of Object.entries(features)) {
    if (Object.hasOwn(CUSTODIAL_FEATURES, key)) throw new Error(`Duplicate custodial feature: ${key}`);
    if (!Array.isArray(prefixes) || prefixes.some(p => typeof p !== 'string' || !p.startsWith('/api/'))) {
      throw new TypeError(`Invalid custodial feature: ${key}`);
    }
    CUSTODIAL_FEATURES[key] = Object.freeze([...prefixes]);
  }
}

/** Failed/unknown/custodial responses never hide features. */
export function productModeState(data) {
  const productMode = ['custodial', 'noncustodial'].includes(data?.productMode) ? data.productMode : null;
  return {
    productMode,
    disabledApiPrefixes: productMode === 'noncustodial' && Array.isArray(data.disabledApiPrefixes)
      ? data.disabledApiPrefixes.filter(p => typeof p === 'string' && p.startsWith('/api/')) : [],
  };
}
