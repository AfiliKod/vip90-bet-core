/**
 * Pure helpers of the wallet screening settings tab (WalletScreeningSettings.jsx): the TRON status the screening
 * settings API answers (`GET /api/admin/compliance/screening` → `status.tron`, server/src/compliance/screening/admin.js)
 * and the operator policy write that changes `walletScreening.tron` (`PUT /api/admin/compliance/policy`).
 *
 * The API decides: `enforce` is refused with `409 SCREENING_TRON_VENDOR_REQUIRED` unless the operator's provider
 * (and the platform's optional layer) can screen TRON. The tab offers `enforce` only when `status.tron.capable`
 * says so, and shows the API's own message when a write is refused anyway (the provider changed meanwhile).
 */

export const TRON_RULES = Object.freeze(['monitor', 'enforce']);

/** The rule keys the operator policy write accepts (server/src/validators/compliance.js `policyRulesSchema`). */
export const POLICY_RULE_KEYS = Object.freeze([
  'blockedCountries', 'minimumAge', 'kycRequiredFor', 'allowedCurrencies', 'blockedProducts', 'depositLimits',
  'selfExclusionRequired', 'geoBlock', 'walletScreening',
]);
const GEO_BLOCK_KEYS = ['mode', 'blockedRegions', 'unknownCountry', 'unknownRegion'];
const LIMIT_KEYS = ['daily', 'weekly', 'monthly'];

/**
 * The TRON part of the screening settings view, with defaults for a missing or older answer.
 * @param {object|null|undefined} status `status` of the screening settings answer
 * @returns {{ capable: boolean, reason: string|null, mode: string, rule: 'monitor'|'enforce', source: string,
 *   warning: string|null, known: boolean }} `known`: the API answered a TRON status at all
 */
export function tronStatus(status) {
  const tron = status?.tron;
  if (!tron || typeof tron !== 'object') {
    return { capable: false, reason: null, mode: 'off', rule: 'monitor', source: 'default', warning: null, known: false };
  }
  return {
    capable: tron.capable === true,
    reason: typeof tron.reason === 'string' && tron.reason ? tron.reason : null,
    mode: typeof tron.mode === 'string' && tron.mode ? tron.mode : 'off',
    rule: tron.rule === 'enforce' ? 'enforce' : 'monitor',
    source: typeof tron.source === 'string' && tron.source ? tron.source : 'default',
    warning: typeof tron.warning === 'string' && tron.warning ? tron.warning : null,
    known: true,
  };
}

/**
 * The choices of the TRON rule: `enforce` only while the provider can screen TRON. An operator already enforcing
 * (a legacy policy, or the provider lost TRON since) keeps `enforce` shown as its current value, still disabled,
 * so the only move offered is back to `monitor`.
 * @returns {{ value: 'monitor'|'enforce', disabled: boolean }[]}
 */
export function tronRuleOptions(tron) {
  const capable = tron?.capable === true;
  return TRON_RULES.map((value) => ({ value, disabled: value === 'enforce' && !capable }));
}

/** The operator's own stated TRON rule (`null`: the operator level says nothing; the effective rule comes from elsewhere). */
export function operatorTronRule(operatorCurrent) {
  const tron = operatorCurrent?.rules?.walletScreening?.tron;
  return TRON_RULES.includes(tron) ? tron : null;
}

const present = (v) => v !== null && v !== undefined;

function cleanRules(rules) {
  const out = {};
  for (const key of POLICY_RULE_KEYS) {
    const value = rules?.[key];
    if (!present(value) || key === 'walletScreening') continue;
    if (key === 'geoBlock') {
      const geo = {};
      for (const k of GEO_BLOCK_KEYS) if (present(value[k])) geo[k] = value[k];
      if (Object.keys(geo).length) out.geoBlock = geo;
      continue;
    }
    if (key === 'depositLimits') {
      const limits = {};
      for (const k of LIMIT_KEYS) if (present(value[k])) limits[k] = value[k];
      out.depositLimits = limits;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * The body of `PUT /api/admin/compliance/policy` that changes only the operator's TRON rule: the operator level's
 * current rules as the write schema accepts them (stored extras such as `_id` and empty values dropped), its
 * screening mode kept, `walletScreening.tron` set, and the version read as the optimistic lock.
 * @param {object|null} operatorCurrent `operator.current` of `GET /api/admin/compliance/policy` (null: no operator policy yet)
 * @param {'monitor'|'enforce'} tron
 */
export function operatorPolicyWithTron(operatorCurrent, tron) {
  if (!TRON_RULES.includes(tron)) throw new TypeError(`TRON rule must be monitor or enforce (got ${tron})`);
  const rules = cleanRules(operatorCurrent?.rules || {});
  const mode = operatorCurrent?.rules?.walletScreening?.mode;
  rules.walletScreening = { ...(present(mode) ? { mode } : {}), tron };
  return { rules, expectedVersion: Number(operatorCurrent?.version) || 0 };
}

/**
 * The text of a refused write or a failed load: a translation for the codes the tab knows, else the API's own
 * message (the TRON refusal names what is missing), else a generic text.
 * @param {any} error an axios error
 * @param {(key: string) => string} t
 */
export function screeningErrorMessage(error, t) {
  const body = error?.response?.data?.error;
  const code = typeof body?.code === 'string' ? body.code : null;
  const message = typeof body?.message === 'string' && body.message ? body.message : null;
  if (code === 'SCREENING_TRON_VENDOR_REQUIRED' && message) return `${t('admin.walletScreening.err.vendorRequired')} ${message}`;
  if (code === 'POLICY_VERSION_CONFLICT') return t('admin.walletScreening.err.versionConflict');
  return message || t('admin.walletScreening.err.generic');
}
