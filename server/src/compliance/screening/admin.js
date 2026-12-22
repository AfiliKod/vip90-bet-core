/**
 * Wallet screening settings API (./settings.js), shared by the tenant and platform routes.
 *
 * Operator (tenant staff, `/api/admin/compliance/screening`): the operator's own provider and credentials.
 *   GET  (`admin:settings:read`)   provider, base URL, chain, review action, Elliptic thresholds, oracle chain;
 *                                  the API key, secret and RPC URL masked, with where each value comes from
 *   PUT  (`admin:settings:write`)  { provider?, apiKey?, apiSecret?, baseUrl?, chain?, reviewAction?,
 *                                  ellipticReviewScore?, ellipticBlockScore?, oracleChainId?, rpcUrl?,
 *                                  clear?: ['apiKey'|'apiSecret'|'rpcUrl'] }
 *                                  an empty or missing secret leaves the stored one; `clear` removes it
 *
 * Platform (`/api/platform/compliance/screening-settings`, `platform:tenants:manage`): the platform's own
 * optional provider, consulted before every operator's (`provider: none` switches it off).
 *
 * Both answer the effective state too: `status.misconfigured` (the reason every screening is refused, e.g.
 * the mock in production or the oracle without an RPC URL). Secrets are never returned or logged.
 *
 * TRON (./tron.js): `status.tron` says whether TRON addresses (CORE's TRC20 custody) are screened —
 * `{ capable, reason }` for the layer and, in the operator view, the effective policy (`mode`, `rule`:
 * monitor | enforce, `source`: policy | legacy | default) with a warning when TRON is enforced without a
 * TRON-capable provider (every TRON deposit and withdrawal answers 503; a policy stored before the rule
 * existed keeps working that way until it is changed). A PUT that would replace a TRON-capable provider with
 * one that is not while an affected operator enforces TRON is refused: `409 SCREENING_TRON_VENDOR_REQUIRED`.
 */
import { createError } from '../../middleware/error.js';
import Tenant from '../../models/Tenant.js';
import { resolvePolicy } from '../service.js';
import { loadScreeningConfig } from './config.js';
import {
  operatorScreeningStore, platformScreeningStore, parseScreeningSettings, notifyScreeningSettingsChanged, SCREENING_SECRET_NAMES,
} from './settings.js';
import { layerTronCapability, tronCapability, tronVendorRequired } from './tron.js';

/** The effective TRON rule of a tenant, or null when the policy cannot be read (no database). */
async function effectiveTron(tenantId) {
  try {
    const ws = (await resolvePolicy({ tenantId, useCache: false })).rules?.walletScreening || {};
    return { mode: ws.mode || 'off', rule: ws.tron || 'monitor', source: ws.tronSource || 'default' };
  } catch {
    return null;
  }
}

/** The operator view's TRON status (both layers count: the platform's is asked first). */
async function operatorTronStatus(tenantId, operatorSettings, env) {
  const cap = await tronCapability(tenantId, { operatorSettings, env });
  const policy = await effectiveTron(tenantId);
  const reason = !cap.operator.capable ? cap.operator.reason : (cap.platform.capable ? null : `platform layer: ${cap.platform.reason}`);
  const out = { capable: cap.capable, reason, ...(policy || {}), warning: null };
  if (policy && policy.mode !== 'off' && !cap.capable) {
    if (policy.rule === 'enforce' && policy.mode === 'enforce') {
      out.warning = `TRON screening is enforced (${policy.source === 'legacy' ? 'a policy stored before walletScreening.tron existed' : 'walletScreening.tron enforce'}) `
        + `but cannot run (${reason}): every TRON deposit and withdrawal is refused with 503 SCREENING_UNAVAILABLE. `
        + 'Configure a TRON-capable provider or set walletScreening.tron to "monitor".';
    } else {
      out.warning = `TRON addresses are not screened (${reason}): each is recorded as SCREENING_UNSUPPORTED_CHAIN in the decision log and let through.`;
    }
  }
  return out;
}

/**
 * The masked settings and the effective status of one layer. The status is the chain-independent part (a
 * testnet demo override is judged per chain when a caller with a chain screens).
 */
export async function screeningSettingsView(store, scope, { optional, env = process.env }) {
  const fields = await store.getAdminView(scope);
  const values = await store.getAll(scope);
  let status;
  try {
    const cfg = loadScreeningConfig({ settings: values, env, chainId: null, optional, label: optional ? 'platform' : 'operator' });
    status = { provider: cfg.provider, misconfigured: cfg.misconfigured, warnings: cfg.warnings };
  } catch (e) {
    status = { provider: values.provider || null, misconfigured: e?.message || String(e), warnings: [] };
  }
  if (optional) {
    const cap = layerTronCapability(values, { optional: true, env });
    status.tron = { capable: cap.capable, reason: cap.reason };
  } else {
    status.tron = await operatorTronStatus(scope.tenantId, values, env);
    if (status.tron.warning) status.warnings = [...status.warnings, status.tron.warning];
  }
  return { settings: fields, status };
}

/** The stored settings after a patch (secrets: an empty value keeps the stored one; `clear` removes it). */
function applyPatch(before, { patch, clear }) {
  const after = { ...before };
  for (const [name, value] of Object.entries(patch)) {
    if (SCREENING_SECRET_NAMES.includes(name) && !value) continue;
    after[name] = value;
  }
  for (const name of clear) after[name] = '';
  return after;
}

/**
 * Refuses a patch that takes TRON screening away from an operator whose policy enforces TRON: the layer could
 * screen TRON before and could not after. A layer that already could not is left alone (no worse).
 */
async function assertTronStillScreened(store, scope, parsed, { optional, env }) {
  store.invalidate(scope.tenantId ?? null, null);
  const before = await store.getAll({ tenantId: scope.tenantId, brandId: scope.brandId });
  const was = layerTronCapability(before, { optional, env });
  const will = layerTronCapability(applyPatch(before, parsed), { optional, env });
  if (!was.capable || will.capable) return;
  const tenantIds = optional
    ? (await Tenant.find({ status: { $ne: 'closed' } }).select('_id').lean()).map((t) => String(t._id))
    : [scope.tenantId];
  const enforcing = [];
  for (const tenantId of tenantIds) {
    const policy = await effectiveTron(tenantId);
    if (policy && policy.mode === 'enforce' && policy.rule === 'enforce') enforcing.push(tenantId);
  }
  if (!enforcing.length) return;
  throw tronVendorRequired(optional
    ? `the platform layer would lose TRON screening (${will.reason}) while ${enforcing.length} operator(s) enforce it`
    : `this change would leave the operator layer without TRON screening: ${will.reason}`);
}

/** Validates and stores a patch, then answers the new view (`req.auditAfter` set to the masked view). */
export async function writeScreeningSettings(store, scope, req, { optional, env = process.env }) {
  let parsed;
  try {
    parsed = parseScreeningSettings(req.body, { allowNone: optional });
  } catch (e) {
    throw createError(400, e.code || 'INVALID_SCREENING_SETTINGS', e.message);
  }
  await assertTronStillScreened(store, scope, parsed, { optional, env });
  await store.update(parsed.patch, { clear: parsed.clear, adminId: req.staff?.id ?? req.user?.id ?? null, ...scope });
  store.invalidate();
  // Every other store of the layer (a product module's, other app servers') drops its 30 s copy now.
  notifyScreeningSettingsChanged(store.screeningLayer ?? (optional ? 'platform' : 'operator'), optional ? null : scope.tenantId);
  const out = await screeningSettingsView(store, { tenantId: scope.tenantId, brandId: scope.brandId }, { optional, env });
  req.auditAfter = { settings: out.settings.map(({ key, value, source }) => ({ key, value, source })) };
  return out;
}

export const operatorStore = () => operatorScreeningStore();
export const platformStore = () => platformScreeningStore();
