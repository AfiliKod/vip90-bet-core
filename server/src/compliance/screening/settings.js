/**
 * Where the screening layers keep their settings (CORE's encrypted settings store,
 * config/secretSettingsStore.js).
 *
 * - Operator layer: one set per tenant (`Setting` rows `screening.<field>`, `scope: 'tenant'`, the tenant's
 *   id). The API key, secret and RPC URL are encrypted (`secret: true`) and never leave the server
 *   unmasked. Only the single-mode default tenant may fall back to the server environment
 *   (`SCREENING_<FIELD>`); in multi mode an operator's settings come from its own rows only.
 * - Platform layer (optional, consulted before every operator's): platform rows
 *   `platformScreening.<field>` (`scope: 'platform'`), with `PLATFORM_SCREENING_<FIELD>` as the fallback.
 *
 * Fields: provider, apiKey (secret), apiSecret (secret), baseUrl, chain, reviewAction,
 * ellipticReviewScore, ellipticBlockScore, oracleChainId, rpcUrl (secret).
 *
 * Every store caches for 30 s, and more than one store reads the same rows: CORE's own, a product module's
 * (built with these factories, e.g. with its own environment shim), and the same stores in every other app
 * server. A write (`notifyScreeningSettingsChanged`, called by the settings API) therefore drops the layer's
 * cache in every live store of this process at once, and publishes the change on the shared store's channel
 * (`scale/sharedStore.js`; Redis with `REDIS_URL`) so every other process drops it too. A missed message only
 * falls back to the 30 s expiry.
 */
import Setting from '../../models/Setting.js';
import { createSecretSettingsStore } from '../../config/secretSettingsStore.js';
import { getSharedStore } from '../../scale/sharedStore.js';
import { PROVIDERS, NO_PROVIDER } from './config.js';

const FIELDS = Object.freeze([
  ['provider', 'PROVIDER', false],
  ['apiKey', 'API_KEY', true],
  ['apiSecret', 'API_SECRET', true],
  ['baseUrl', 'BASE_URL', false],
  ['chain', 'CHAIN', false],
  ['reviewAction', 'REVIEW_ACTION', false],
  ['ellipticReviewScore', 'ELLIPTIC_REVIEW_SCORE', false],
  ['ellipticBlockScore', 'ELLIPTIC_BLOCK_SCORE', false],
  ['oracleChainId', 'ORACLE_CHAIN_ID', false],
  ['rpcUrl', 'RPC_URL', true],
]);
export const SCREENING_SETTING_NAMES = Object.freeze(FIELDS.map(([name]) => name));
export const SCREENING_SECRET_NAMES = Object.freeze(FIELDS.filter(([, , secret]) => secret).map(([name]) => name));

/** Setting key prefixes (`<prefix>.<field>`). */
export const OPERATOR_SCREENING_PREFIX = 'screening';
export const PLATFORM_SCREENING_PREFIX = 'platformScreening';

const fieldsFor = (envPrefix, scope) => FIELDS.map(([name, env, secret]) => ({ name, env: `${envPrefix}${env}`, secret, scope }));

/** Shared-store channel of screening settings changes (`{ layer, tenantId }` JSON). */
export const SCREENING_SETTINGS_CHANNEL = 'compliance:screening-settings:invalidate';
export const SCREENING_LAYERS = Object.freeze(['operator', 'platform']);

// Live stores of this process per layer, held weakly: a store nobody uses any more is collected.
const liveStores = { operator: new Set(), platform: new Set() };
let subscription = null;

function dropLocal(layer, tenantId) {
  for (const ref of liveStores[layer]) {
    const store = ref.deref();
    if (!store) { liveStores[layer].delete(ref); continue; }
    // The operator layer per tenant (every brand of it); the platform layer has one set.
    if (layer === 'operator' && tenantId) store.invalidate(String(tenantId));
    else store.invalidate();
  }
}

function subscribeChanges() {
  if (subscription) return;
  subscription = Promise.resolve()
    .then(() => getSharedStore().subscribe(SCREENING_SETTINGS_CHANNEL, (message) => {
      let change;
      try { change = JSON.parse(message); } catch { return; }
      if (SCREENING_LAYERS.includes(change?.layer)) dropLocal(change.layer, change.tenantId ?? null);
    }))
    .catch((e) => {
      subscription = null; // retried when the next store is made or the next change is written
      console.warn(`[screening] settings change channel unavailable: ${e?.message || e}`);
    });
}

function track(layer, store) {
  liveStores[layer].add(new WeakRef(store));
  subscribeChanges();
  return Object.assign(store, { screeningLayer: layer });
}

/**
 * A layer's settings changed: drop them from every live store of this process now and tell the other
 * processes. Never throws (a failed publish leaves the 30 s expiry).
 * @param {'operator'|'platform'} layer
 * @param {any} [tenantId] the operator's tenant (operator layer); without one every tenant's copy is dropped
 */
export function notifyScreeningSettingsChanged(layer, tenantId = null) {
  if (!SCREENING_LAYERS.includes(layer)) throw new TypeError(`unknown screening layer: ${layer}`);
  const tid = tenantId ? String(tenantId) : null;
  dropLocal(layer, tid);
  subscribeChanges();
  try {
    Promise.resolve(getSharedStore().publish(SCREENING_SETTINGS_CHANNEL, JSON.stringify({ layer, tenantId: tid })))
      .catch((e) => console.warn(`[screening] settings change not published: ${e?.message || e}`));
  } catch (e) {
    console.warn(`[screening] settings change not published: ${e?.message || e}`);
  }
}

/** The operator layer's store (per tenant). */
export function createOperatorScreeningStore({ env = process.env, ttlMs } = {}) {
  return track('operator', createSecretSettingsStore({
    prefix: OPERATOR_SCREENING_PREFIX,
    fields: fieldsFor('SCREENING_', 'tenant'),
    env,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
    // Only the tenant's own rows: never a platform, brand or legacy row with the same key.
    load: async (keys, { tenantId }) => {
      // Not connected: nothing stored is known (the store falls back like an empty set) instead of
      // buffering the query.
      if (!tenantId || Setting.db.readyState !== 1) return {};
      const rows = await Setting.find({ key: { $in: keys }, tenantId, brandId: null, scope: 'tenant' }).lean();
      return Object.fromEntries(rows.map((row) => [row.key, row.value]));
    },
    save: async (key, value, adminId, { tenantId }) => {
      if (!tenantId) throw new Error('operator screening settings need a tenant');
      const filter = { key, tenantId, brandId: null, scope: 'tenant' };
      if (value == null) return Setting.deleteOne(filter);
      return Setting.updateOne(filter, { $set: { value, updatedBy: adminId ?? null } }, { upsert: true });
    },
  }));
}

/** The platform layer's store. */
export function createPlatformScreeningStore({ env = process.env, ttlMs } = {}) {
  return track('platform', createSecretSettingsStore({
    prefix: PLATFORM_SCREENING_PREFIX,
    scope: 'platform',
    fields: fieldsFor('PLATFORM_SCREENING_', 'platform'),
    env,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
    load: async (keys) => {
      if (Setting.db.readyState !== 1) return {};
      const rows = await Setting.find({ key: { $in: keys }, tenantId: null, brandId: null, scope: 'platform' }).lean();
      return Object.fromEntries(rows.map((row) => [row.key, row.value]));
    },
    save: async (key, value, adminId) => {
      const filter = { key, tenantId: null, brandId: null, scope: 'platform' };
      if (value == null) return Setting.deleteOne(filter);
      return Setting.updateOne(filter, { $set: { value, updatedBy: adminId ?? null } }, { upsert: true });
    },
  }));
}

let operatorStore = null;
let platformStore = null;
export const operatorScreeningStore = () => (operatorStore ??= createOperatorScreeningStore());
export const platformScreeningStore = () => (platformStore ??= createPlatformScreeningStore());

const bad = (message) => Object.assign(new Error(message), { status: 400, code: 'INVALID_SCREENING_SETTINGS' });

/**
 * Validates a settings patch from the API (secrets: an empty or missing value leaves the stored one).
 * @param {object} body
 * @param {{ allowNone?: boolean }} [opts] — the platform layer may be switched off with `none`
 * @returns {{ patch: object, clear: string[] }}
 */
export function parseScreeningSettings(body = {}, { allowNone = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('expected an object');
  const unknown = Object.keys(body).filter((k) => !SCREENING_SETTING_NAMES.includes(k) && k !== 'clear');
  if (unknown.length) throw bad(`unknown field(s): ${unknown.join(', ')}`);
  const patch = {};
  for (const name of SCREENING_SETTING_NAMES) {
    if (body[name] === undefined) continue;
    if (body[name] !== null && typeof body[name] !== 'string' && typeof body[name] !== 'number') throw bad(`${name}: a string`);
    const value = body[name] === null ? '' : String(body[name]).trim();
    if (value.length > 2000) throw bad(`${name}: too long`);
    patch[name] = value;
  }
  if (patch.provider) {
    const allowed = allowNone ? [NO_PROVIDER, ...PROVIDERS] : PROVIDERS;
    if (!allowed.includes(patch.provider.toLowerCase())) throw bad(`provider: one of ${allowed.join(', ')}`);
    patch.provider = patch.provider.toLowerCase();
  }
  if (patch.reviewAction && !['deny', 'allow'].includes(patch.reviewAction.toLowerCase())) throw bad('reviewAction: deny or allow');
  for (const name of ['ellipticReviewScore', 'ellipticBlockScore']) {
    if (patch[name] && !Number.isFinite(Number(patch[name]))) throw bad(`${name}: a number`);
  }
  if (patch.oracleChainId && !(Number.isInteger(Number(patch.oracleChainId)) && Number(patch.oracleChainId) > 0)) throw bad('oracleChainId: a chain id');
  for (const name of ['baseUrl', 'rpcUrl']) {
    if (!patch[name]) continue;
    let url;
    try { url = new URL(patch[name]); } catch { throw bad(`${name}: a URL`); }
    if (!['https:', 'http:'].includes(url.protocol)) throw bad(`${name}: http(s)`);
  }
  const clear = body.clear === undefined ? [] : body.clear;
  if (!Array.isArray(clear) || clear.some((n) => !SCREENING_SECRET_NAMES.includes(n))) {
    throw bad(`clear: a list of ${SCREENING_SECRET_NAMES.join(', ')}`);
  }
  return { patch, clear };
}
