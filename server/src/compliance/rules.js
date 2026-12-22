/**
 * Compliance policy rules (T2.3, ADR D6): pure functions, no database.
 *
 * A policy document carries typed rules at one of three levels: platform,
 * jurisdiction, operator. Every rule here is a hard stop, merged so that the
 * strictest value wins. Because each merge is monotonic (union, max, min,
 * intersection, OR), a lower level can tighten a higher level but never loosen
 * it. No country, licence or jurisdiction is named in code: all of that is data
 * (see `policies/`).
 */

export const POLICY_LEVELS = Object.freeze(['platform', 'jurisdiction', 'operator']);

/** Actions a decision can be requested for. */
export const COMPLIANCE_ACTIONS = Object.freeze(['register', 'deposit', 'withdraw', 'play', 'bet']);

/** Actions the KYC rule can require approved KYC for (registration has no KYC yet). */
export const KYC_ACTIONS = Object.freeze(['deposit', 'withdraw', 'play', 'bet']);

export const DEPOSIT_LIMIT_PERIODS = Object.freeze(['daily', 'weekly', 'monthly']);

/** Reason codes returned in decisions (stable; clients and logs key on them). */
export const REASONS = Object.freeze({
  COUNTRY_BLOCKED: 'COUNTRY_BLOCKED',
  AGE_BELOW_MINIMUM: 'AGE_BELOW_MINIMUM',
  KYC_REQUIRED: 'KYC_REQUIRED',
  CURRENCY_NOT_ALLOWED: 'CURRENCY_NOT_ALLOWED',
  PRODUCT_BLOCKED: 'PRODUCT_BLOCKED',
  DEPOSIT_LIMIT_EXCEEDED: 'DEPOSIT_LIMIT_EXCEEDED',
  // Geo-block (compliance/geo/): the request's country or region, not a declared one.
  REGION_BLOCKED: 'REGION_BLOCKED',
  REGION_UNKNOWN: 'REGION_UNKNOWN',
  COUNTRY_UNKNOWN: 'COUNTRY_UNKNOWN',
  // Wallet screening (compliance/screening/): the wallet's provider answer, or no answer.
  WALLET_SCREENED_OUT: 'WALLET_SCREENED_OUT',
  WALLET_SCREENING_UNAVAILABLE: 'WALLET_SCREENING_UNAVAILABLE',
  // The layer's provider cannot screen the address's chain (e.g. an EVM-only provider and a TRON address).
  SCREENING_UNSUPPORTED_CHAIN: 'SCREENING_UNSUPPORTED_CHAIN',
});

/**
 * Geo-block modes, least to most strict. `off`: nothing is checked; `report`: a request that would
 * be refused is logged and let through; `enforce`: it is refused.
 */
export const GEO_BLOCK_MODES = Object.freeze(['off', 'report', 'enforce']);
/** What to do when the request's country (or, for a country with blocked regions, its region) is unknown. */
export const GEO_UNKNOWN_ACTIONS = Object.freeze(['allow', 'deny']);
const REGION_CODE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
/** Wallet screening modes, least to most strict (same meaning as the geo-block's). */
export const WALLET_SCREENING_MODES = GEO_BLOCK_MODES;
/**
 * What wallet screening does with a TRON address (CORE's TRC20 custody) when a layer's provider cannot screen
 * TRON, least to most strict:
 *   monitor  that layer is skipped: `SCREENING_UNSUPPORTED_CHAIN` is written to the decision log and the
 *            request goes on (the default);
 *   enforce  the missing answer counts like an outage: refused with 503 in `mode: enforce`. Only an operator
 *            level with a TRON-capable provider may choose it (compliance/screening/tron.js).
 * A level written before this rule existed that says `mode: enforce` and nothing about TRON reads as
 * `enforce` (legacy: it keeps its behaviour, the admin settings view warns).
 */
export const WALLET_SCREENING_TRON_MODES = Object.freeze(['monitor', 'enforce']);

const upperList = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((v) => String(v).trim().toUpperCase()).filter(Boolean))].sort();
const lowerList = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((v) => String(v).trim().toLowerCase()).filter(Boolean))].sort();
const positiveOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const oneOfOrNull = (v, allowed) => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : null;
  return allowed.includes(s) ? s : null;
};

/**
 * Canonical geo-block settings of one level. `null` = no opinion at this level.
 *   mode            off | report | enforce
 *   blockedRegions  ISO 3166-2 codes (e.g. UA-43); the countries are the policy's `blockedCountries`
 *   unknownCountry  allow | deny — no trusted country for the request
 *   unknownRegion   allow | deny — a country with blocked regions, but the region is unknown
 */
export function normalizeGeoBlock(geo = {}) {
  const g = geo || {};
  return {
    mode: oneOfOrNull(g.mode, GEO_BLOCK_MODES),
    blockedRegions: upperList(g.blockedRegions).filter((r) => REGION_CODE.test(r)),
    unknownCountry: oneOfOrNull(g.unknownCountry, GEO_UNKNOWN_ACTIONS),
    unknownRegion: oneOfOrNull(g.unknownRegion, GEO_UNKNOWN_ACTIONS),
  };
}

/** The strictest of several modes (null when no level has one). */
function strictestMode(modes, order) {
  const set = modes.filter(Boolean);
  return set.length ? order[Math.max(...set.map((m) => order.indexOf(m)))] : null;
}

/**
 * Strictest geo-block of several levels: the strictest mode, the union of the regions, and `deny`
 * for an unknown country/region as soon as one level says so (`allow` only when a level says so
 * and none says `deny`; no level: null, which the geo-block reads as `deny`).
 */
function mergeGeoBlock(list) {
  const modes = list.map((g) => g.mode).filter(Boolean);
  const strictest = (key) => {
    const values = list.map((g) => g[key]).filter(Boolean);
    if (values.includes('deny')) return 'deny';
    return values.length ? 'allow' : null;
  };
  return {
    mode: modes.length ? GEO_BLOCK_MODES[Math.max(...modes.map((m) => GEO_BLOCK_MODES.indexOf(m)))] : null,
    blockedRegions: [...new Set(list.flatMap((g) => g.blockedRegions))].sort(),
    unknownCountry: strictest('unknownCountry'),
    unknownRegion: strictest('unknownRegion'),
  };
}

/** Canonical wallet screening rule of one level: `{ mode, tron }`, null = no opinion. */
export function normalizeWalletScreening(ws = {}) {
  const w = ws || {};
  return { mode: oneOfOrNull(w.mode, WALLET_SCREENING_MODES), tron: oneOfOrNull(w.tron, WALLET_SCREENING_TRON_MODES) };
}

/** A level that enforces screening and says nothing about TRON: stored before `tron` existed (legacy). */
export const isLegacyTronEnforce = (ws) => ws?.mode === 'enforce' && !ws?.tron;

/**
 * The effective TRON rule of several (normalised) levels: an explicit `enforce` wins, then a legacy level,
 * then `monitor` (stated or by default).
 * @returns {{ tron: 'monitor'|'enforce', tronSource: 'policy'|'legacy'|'default' }}
 */
function mergeTron(list) {
  if (list.some((w) => w.tron === 'enforce')) return { tron: 'enforce', tronSource: 'policy' };
  if (list.some(isLegacyTronEnforce)) return { tron: 'enforce', tronSource: 'legacy' };
  if (list.some((w) => w.tron === 'monitor')) return { tron: 'monitor', tronSource: 'policy' };
  return { tron: 'monitor', tronSource: 'default' };
}

/**
 * Canonical form of one level's rules. Missing values mean "no opinion" at this
 * level; an empty or missing `allowedCurrencies` means "unrestricted".
 * @param {object} [rules]
 */
export function normalizeRules(rules = {}) {
  const r = rules || {};
  const limits = r.depositLimits || {};
  const currencies = upperList(r.allowedCurrencies);
  return {
    blockedCountries: upperList(r.blockedCountries),
    minimumAge: Number.isInteger(r.minimumAge) && r.minimumAge > 0 ? r.minimumAge : null,
    kycRequiredFor: lowerList(r.kycRequiredFor).filter((a) => KYC_ACTIONS.includes(a)),
    allowedCurrencies: currencies.length ? currencies : null,
    blockedProducts: lowerList(r.blockedProducts),
    depositLimits: Object.fromEntries(DEPOSIT_LIMIT_PERIODS.map((p) => [p, positiveOrNull(limits[p])])),
    selfExclusionRequired: r.selfExclusionRequired === true,
    geoBlock: normalizeGeoBlock(r.geoBlock),
    walletScreening: normalizeWalletScreening(r.walletScreening),
  };
}

/** Rules with no opinion on anything: the identity element of `mergeRules`. */
export function emptyRules() {
  return normalizeRules({});
}

/**
 * Merge any number of levels; the strictest value wins for every rule.
 *   blockedCountries, kycRequiredFor, blockedProducts → union
 *   minimumAge                                        → maximum
 *   allowedCurrencies                                 → intersection (null = unrestricted)
 *   depositLimits.*                                   → minimum (null = no limit)
 *   selfExclusionRequired                             → OR
 *   geoBlock                                          → strictest mode, region union, deny wins
 *   walletScreening.mode                              → strictest mode
 *   walletScreening.tron                              → enforce (stated, then legacy) wins, else monitor
 * Order does not matter (commutative and associative), so "operator only
 * tightens" holds by construction.
 * @param {object[]} levels
 */
export function mergeRules(levels) {
  const all = levels.map(normalizeRules);
  const union = (key) => [...new Set(all.flatMap((r) => r[key]))].sort();
  const ages = all.map((r) => r.minimumAge).filter((v) => v != null);
  let currencies = null;
  for (const r of all) {
    if (!r.allowedCurrencies) continue;
    currencies = currencies ? currencies.filter((c) => r.allowedCurrencies.includes(c)) : [...r.allowedCurrencies];
  }
  const depositLimits = {};
  for (const p of DEPOSIT_LIMIT_PERIODS) {
    const values = all.map((r) => r.depositLimits[p]).filter((v) => v != null);
    depositLimits[p] = values.length ? Math.min(...values) : null;
  }
  return {
    blockedCountries: union('blockedCountries'),
    minimumAge: ages.length ? Math.max(...ages) : null,
    kycRequiredFor: union('kycRequiredFor'),
    // An empty intersection is kept as [] on purpose: nothing is allowed.
    allowedCurrencies: currencies,
    blockedProducts: union('blockedProducts'),
    depositLimits,
    selfExclusionRequired: all.some((r) => r.selfExclusionRequired),
    geoBlock: mergeGeoBlock(all.map((r) => r.geoBlock)),
    walletScreening: {
      mode: strictestMode(all.map((r) => r.walletScreening.mode), WALLET_SCREENING_MODES),
      ...mergeTron(all.map((r) => r.walletScreening)),
    },
  };
}

/** Whole years between `dob` and `now`, or null when unknown. */
export function ageInYears(dob, now = new Date()) {
  if (!dob) return null;
  const birth = dob instanceof Date ? dob : new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age;
}

/**
 * Whether `dob` meets `minimumAge` at `now` (null when the date is unknown).
 * Same arithmetic as the pre-policy 18+ check: birthday + N years <= now.
 */
export function meetsMinimumAge(dob, minimumAge, now = new Date()) {
  if (!dob) return null;
  const birth = dob instanceof Date ? dob : new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  if (!minimumAge) return true;
  const threshold = new Date(birth);
  threshold.setFullYear(threshold.getFullYear() + minimumAge);
  return threshold <= now;
}

/**
 * Evaluate an effective policy for one action. Pure: no I/O, no logging.
 *
 * `subject` fields are optional; a rule whose input is unknown is not
 * evaluated, except KYC: when the policy requires KYC for the action, a
 * missing `kyc` value counts as not approved (fail closed).
 *   country        ISO 3166-1 alpha-2
 *   dateOfBirth    Date | ISO string
 *   kyc            'approved' | 'missing' | 'not_enforced'
 *   currency, product, amount
 *   depositTotals  { daily, weekly, monthly } already deposited in the period
 *
 * @param {{ rules: object, policyVersions: object }} policy effective policy
 * @param {string} action one of COMPLIANCE_ACTIONS
 * @param {object} [subject]
 * @param {{ now?: Date }} [options]
 */
export function evaluatePolicy(policy, action, subject = {}, { now = new Date() } = {}) {
  if (!COMPLIANCE_ACTIONS.includes(action)) throw new TypeError(`Unknown compliance action: ${action}`);
  const rules = policy.rules;
  const reasons = [];
  const deny = (code, rule, extra = {}) => reasons.push({ code, rule, ...extra });

  const country = subject.country ? String(subject.country).toUpperCase() : null;
  if (country && rules.blockedCountries.includes(country)) deny(REASONS.COUNTRY_BLOCKED, 'blockedCountries');

  if (rules.minimumAge && meetsMinimumAge(subject.dateOfBirth, rules.minimumAge, now) === false) {
    deny(REASONS.AGE_BELOW_MINIMUM, 'minimumAge', { minimumAge: rules.minimumAge });
  }

  const kycRequired = rules.kycRequiredFor.includes(action);
  if (kycRequired && subject.kyc !== 'approved' && subject.kyc !== 'not_enforced') {
    deny(REASONS.KYC_REQUIRED, 'kycRequiredFor');
  }

  const currency = subject.currency ? String(subject.currency).toUpperCase() : null;
  if (currency && rules.allowedCurrencies && !rules.allowedCurrencies.includes(currency)) {
    deny(REASONS.CURRENCY_NOT_ALLOWED, 'allowedCurrencies');
  }

  const product = subject.product ? String(subject.product).toLowerCase() : null;
  if (product && rules.blockedProducts.includes(product)) deny(REASONS.PRODUCT_BLOCKED, 'blockedProducts');

  if (action === 'deposit') {
    const amount = Number(subject.amount) || 0;
    const totals = subject.depositTotals || {};
    for (const p of DEPOSIT_LIMIT_PERIODS) {
      const cap = rules.depositLimits[p];
      if (cap != null && (Number(totals[p]) || 0) + amount > cap) {
        deny(REASONS.DEPOSIT_LIMIT_EXCEEDED, `depositLimits.${p}`, { limit: cap });
      }
    }
  }

  return {
    action,
    allowed: reasons.length === 0,
    reasons,
    requirements: { kyc: kycRequired, minimumAge: rules.minimumAge },
    policyVersions: policy.policyVersions,
  };
}

/** Which subject facts an evaluation needs, so callers load only what matters. */
export function subjectNeeds(rules, action) {
  return {
    kyc: rules.kycRequiredFor.includes(action),
    dateOfBirth: rules.minimumAge != null,
    depositTotals: action === 'deposit' && DEPOSIT_LIMIT_PERIODS.some((p) => rules.depositLimits[p] != null),
  };
}
