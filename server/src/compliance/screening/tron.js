/**
 * TRON (TRC20) wallet screening on CORE's custody: whether a screening layer can screen TRON, and when the
 * policy rule `walletScreening.tron` may say `enforce` (compliance/rules.js).
 *
 * The production default provider (the Chainalysis Sanctions Oracle) is EVM-only. So:
 * - `walletScreening.tron: monitor` (the default): a TRON address is screened by every layer whose provider
 *   can screen TRON; a layer that cannot is skipped and `SCREENING_UNSUPPORTED_CHAIN` is written to the
 *   tenant's decision log (./guard.js).
 * - `walletScreening.tron: enforce`: may be written only at the operator level and only while that operator
 *   has a TRON-capable provider (and the platform's optional layer is off or TRON-capable). Otherwise the
 *   policy API answers `409 SCREENING_TRON_VENDOR_REQUIRED`, so no operator ends up with every TRON deposit
 *   answering 503. The screening settings API refuses the reverse move (a TRON-capable provider replaced by
 *   one that is not while TRON is enforced) with the same code (./admin.js).
 *
 * Imports no compliance service (service.js calls in here).
 */
import { createError } from '../../middleware/error.js';
import { loadScreeningConfig, providerSupports, NO_PROVIDER } from './config.js';
import { operatorScreeningStore, platformScreeningStore } from './settings.js';

export const TRON_VENDOR_REQUIRED = 'SCREENING_TRON_VENDOR_REQUIRED';
export const TRON_ENFORCE_OPERATOR_ONLY = 'SCREENING_TRON_ENFORCE_OPERATOR_ONLY';

/**
 * Whether one layer's settings screen TRON.
 * @param {Record<string, string|undefined>} settings
 * @param {{ optional: boolean, env?: object }} opts — `optional`: the platform's layer (`none` = off)
 * @returns {{ provider: string|null, enabled: boolean, capable: boolean, reason: string|null }}
 *   `capable`: a TRON address gets an answer from this layer (a switched-off layer asks nobody: capable)
 */
export function layerTronCapability(settings, { optional, env = process.env }) {
  let cfg;
  try {
    cfg = loadScreeningConfig({ settings, env, chainId: null, optional, label: optional ? 'platform' : 'operator' });
  } catch (e) {
    return { provider: settings?.provider || null, enabled: true, capable: false, reason: e?.message || String(e) };
  }
  if (cfg.provider === NO_PROVIDER && !cfg.misconfigured) return { provider: NO_PROVIDER, enabled: false, capable: true, reason: null };
  if (!providerSupports(cfg.provider, 'tron')) {
    return { provider: cfg.provider, enabled: true, capable: false, reason: `provider ${cfg.provider} cannot screen TRON addresses` };
  }
  if (cfg.misconfigured) return { provider: cfg.provider, enabled: true, capable: false, reason: cfg.misconfigured };
  return { provider: cfg.provider, enabled: true, capable: true, reason: null };
}

/**
 * Both layers of one operator (fresh reads: policy and settings writes are rare).
 * @returns {Promise<{ capable: boolean, operator: object, platform: object }>}
 */
export async function tronCapability(tenantId, {
  operatorStore = operatorScreeningStore(), platformStore = platformScreeningStore(), env = process.env,
  operatorSettings, platformSettings,
} = {}) {
  const tid = tenantId ? String(tenantId) : null;
  if (operatorSettings === undefined) {
    operatorStore.invalidate(tid, null);
    operatorSettings = await operatorStore.getAll({ tenantId: tid, brandId: null });
  }
  if (platformSettings === undefined) {
    platformStore.invalidate(null, null);
    platformSettings = await platformStore.getAll({ tenantId: null, brandId: null });
  }
  const operator = layerTronCapability(operatorSettings, { optional: false, env });
  const platform = layerTronCapability(platformSettings, { optional: true, env });
  return { capable: operator.capable && platform.capable, operator, platform };
}

/** The refusal of an enforce that would answer 503 for every TRON address. */
export function tronVendorRequired(detail) {
  return createError(409, TRON_VENDOR_REQUIRED,
    'walletScreening.tron "enforce" needs a TRON-capable screening provider for this operator '
    + `(${detail}). Configure one (chainalysis-sanctions, chainalysis-risk, trm or elliptic) or use "monitor".`);
}

/**
 * Policy write check (compliance/service.js `writePolicy`): `tron: enforce` at `level`.
 * @param {{ level: string, tenantId?: any, deps?: object }} input
 */
export async function assertTronEnforceAllowed({ level, tenantId = null, deps = {} }) {
  if (level !== 'operator') {
    throw createError(400, TRON_ENFORCE_OPERATOR_ONLY,
      'walletScreening.tron "enforce" can be set only on an operator policy (each operator\'s own provider decides whether TRON can be screened)');
  }
  const cap = await tronCapability(tenantId, deps);
  if (!cap.operator.capable) throw tronVendorRequired(`operator layer: ${cap.operator.reason}`);
  if (!cap.platform.capable) throw tronVendorRequired(`platform layer: ${cap.platform.reason}`);
}
