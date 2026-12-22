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
 */
import { createError } from '../../middleware/error.js';
import { loadScreeningConfig } from './config.js';
import {
  operatorScreeningStore, platformScreeningStore, parseScreeningSettings, notifyScreeningSettingsChanged,
} from './settings.js';

/**
 * The masked settings and the effective status of one layer. The status is the chain-independent part (a
 * testnet demo override is judged per chain when a caller with a chain screens).
 */
export async function screeningSettingsView(store, scope, { optional }) {
  const fields = await store.getAdminView(scope);
  const values = await store.getAll(scope);
  let status;
  try {
    const cfg = loadScreeningConfig({ settings: values, env: process.env, chainId: null, optional, label: optional ? 'platform' : 'operator' });
    status = { provider: cfg.provider, misconfigured: cfg.misconfigured, warnings: cfg.warnings };
  } catch (e) {
    status = { provider: values.provider || null, misconfigured: e?.message || String(e), warnings: [] };
  }
  return { settings: fields, status };
}

/** Validates and stores a patch, then answers the new view (`req.auditAfter` set to the masked view). */
export async function writeScreeningSettings(store, scope, req, { optional }) {
  let parsed;
  try {
    parsed = parseScreeningSettings(req.body, { allowNone: optional });
  } catch (e) {
    throw createError(400, e.code || 'INVALID_SCREENING_SETTINGS', e.message);
  }
  await store.update(parsed.patch, { clear: parsed.clear, adminId: req.staff?.id ?? req.user?.id ?? null, ...scope });
  store.invalidate();
  // Every other store of the layer (a product module's, other app servers') drops its 30 s copy now.
  notifyScreeningSettingsChanged(store.screeningLayer ?? (optional ? 'platform' : 'operator'), optional ? null : scope.tenantId);
  const out = await screeningSettingsView(store, { tenantId: scope.tenantId, brandId: scope.brandId }, { optional });
  req.auditAfter = { settings: out.settings.map(({ key, value, source }) => ({ key, value, source })) };
  return out;
}

export const operatorStore = () => operatorScreeningStore();
export const platformStore = () => platformScreeningStore();
