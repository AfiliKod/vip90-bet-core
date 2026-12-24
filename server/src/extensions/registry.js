import { readdir } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isAbsolute, join } from 'node:path';

export const custodialProductMode = () => ({ mode: 'custodial', disabledApiPrefixes: [] });

/**
 * Validate the optional `migrationsDir` manifest field: an absolute path to an
 * existing directory the migration runner scans. Shared with
 * `server/migrations/index.js` so a module source is accepted (or refused) the
 * same way wherever it comes from.
 * @param {unknown} value
 * @param {string} [key] module key, for the error message
 * @returns {string} the validated directory
 * @throws {TypeError} when the value is not an absolute path to an existing directory
 */
export function assertMigrationsDir(value, key = '?') {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`Invalid migrationsDir for extension ${key}: expected a directory path string`);
  }
  if (!isAbsolute(value)) {
    throw new TypeError(`Invalid migrationsDir for extension ${key}: must be an absolute path`);
  }
  let stats;
  try {
    stats = statSync(value);
  } catch {
    throw new TypeError(`Invalid migrationsDir for extension ${key}: no such directory`);
  }
  if (!stats.isDirectory()) {
    throw new TypeError(`Invalid migrationsDir for extension ${key}: not a directory`);
  }
  return value;
}

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** Upper bound of a `platformRoutes[].bodyLimit` (1 MB). */
export const MAX_PLATFORM_BODY_LIMIT = 1024 * 1024;
const BODY_LIMIT_UNITS = { b: 1, kb: 1024, mb: 1024 * 1024 };

/**
 * Parse a `platformRoutes[].bodyLimit`: a positive integer of bytes or a string such as
 * `'256kb'` / `'1mb'` (units b, kb, mb; 1 kb = 1024 bytes), at most {@link MAX_PLATFORM_BODY_LIMIT}.
 * @param {unknown} value
 * @returns {number|null} the limit in bytes, or null when the value is invalid or over the cap
 */
export function parseBodyLimit(value) {
  let bytes = null;
  if (typeof value === 'number') bytes = value;
  else if (typeof value === 'string') {
    const match = value.trim().toLowerCase().match(/^(\d+)\s*(b|kb|mb)?$/);
    if (match) bytes = Number(match[1]) * BODY_LIMIT_UNITS[match[2] || 'b'];
  }
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_PLATFORM_BODY_LIMIT) return null;
  return bytes;
}
/** Upper bound of a finance source's `lookbackDays` (days recomputed before the aggregated day). */
export const MAX_FINANCE_LOOKBACK_DAYS = 31;

/**
 * Validate the optional `financeSources` manifest field:
 * `[{ key, dailyStats(tenantId, range), lookbackDays? }]` with unique keys.
 * @param {unknown} value
 * @param {string} [key] module key, for the error message
 * @throws {TypeError} when an entry breaks the contract
 */
export function assertFinanceSources(value, key = '?') {
  const fail = (why) => { throw new TypeError(`Invalid financeSources for extension ${key}: ${why}`); };
  if (!Array.isArray(value)) fail('expected an array');
  const seen = new Set();
  for (const source of value) {
    if (!source || typeof source !== 'object') fail('expected objects');
    if (typeof source.key !== 'string' || !KEY_PATTERN.test(source.key)) fail('invalid source key');
    if (seen.has(source.key)) fail(`duplicate source key ${source.key}`);
    seen.add(source.key);
    if (typeof source.dailyStats !== 'function') fail(`source ${source.key} needs a dailyStats function`);
    if (source.lookbackDays !== undefined && (!Number.isInteger(source.lookbackDays)
      || source.lookbackDays < 0 || source.lookbackDays > MAX_FINANCE_LOOKBACK_DAYS)) {
      fail(`source ${source.key} lookbackDays must be an integer 0-${MAX_FINANCE_LOOKBACK_DAYS}`);
    }
  }
}

/** Tenant statuses during which CORE stops serving a tenant's host, except a module's `windDownRoutes`. */
export const WIND_DOWN_TENANT_STATUSES = Object.freeze(['suspended', 'closed']);

/**
 * Validate the optional `windDownRoutes` manifest field: `/api/` path prefixes the module keeps
 * serving while its tenant is `suspended` or `closed` (obligations owed to players, e.g. exits).
 * @param {unknown} value
 * @param {string} [key] module key, for the error message
 * @throws {TypeError} when an entry is not an `/api/` prefix
 */
export function assertWindDownRoutes(value, key = '?') {
  if (!Array.isArray(value) || value.some(p => typeof p !== 'string' || !p.startsWith('/api/') || p.length < 6)) {
    throw new TypeError(`Invalid windDownRoutes for extension ${key}: expected /api/ path prefixes`);
  }
}

/**
 * Validate the optional `goLiveGates` manifest field: `[{ key, evaluate(tenant) }]` with unique keys;
 * `evaluate` answers `{ passed, detail?, required? }` for CORE's tenant go-live checklist.
 * @param {unknown} value
 * @param {string} [key] module key, for the error message
 * @throws {TypeError} when an entry breaks the contract
 */
export function assertGoLiveGates(value, key = '?') {
  const fail = (why) => { throw new TypeError(`Invalid goLiveGates for extension ${key}: ${why}`); };
  if (!Array.isArray(value)) fail('expected an array');
  const seen = new Set();
  for (const gate of value) {
    if (!gate || typeof gate !== 'object') fail('expected objects');
    if (typeof gate.key !== 'string' || !KEY_PATTERN.test(gate.key)) fail('invalid gate key');
    if (seen.has(gate.key)) fail(`duplicate gate key ${gate.key}`);
    seen.add(gate.key);
    if (typeof gate.evaluate !== 'function') fail(`gate ${gate.key} needs an evaluate function`);
  }
}

/**
 * CSP directives a module may extend (helmet's camelCase names). Directives that only restrict
 * (`default-src`, `frame-ancestors`, `object-src`, `base-uri`, `form-action`) stay CORE's.
 */
export const MODULE_CSP_DIRECTIVES = Object.freeze([
  'connectSrc', 'imgSrc', 'scriptSrc', 'styleSrc', 'fontSrc', 'frameSrc', 'mediaSrc', 'workerSrc',
]);

// A scheme source (`blob:`, `wss:`) or an origin: optional scheme, `*.` wildcard, host and port. No path
// or query, so a credentialed URL (an RPC endpoint with its key in the path) can never reach the
// public header; quoted keywords ('unsafe-eval', nonces, hashes), a bare `*` and separators are refused.
const CSP_SOURCE = /^(?:[a-z][a-z0-9+.-]*:|(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::(?:\d{1,5}|\*))?)$/i;

/**
 * Validate what a module's `cspDirectives(tenant)` answered: `{ <directive>: [source, …] }` with
 * directives from {@link MODULE_CSP_DIRECTIVES} and plain scheme or host sources.
 * @param {unknown} value
 * @param {string} [key] module key, for the error message
 * @returns {Record<string, string[]>} a copy without duplicate sources
 * @throws {TypeError} when the value breaks the contract
 */
export function assertCspDirectives(value, key = '?') {
  const fail = (why) => { throw new TypeError(`Invalid cspDirectives for extension ${key}: ${why}`); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected an object');
  const out = {};
  for (const [directive, sources] of Object.entries(value)) {
    if (!MODULE_CSP_DIRECTIVES.includes(directive)) fail(`directive ${directive} cannot be extended`);
    if (!Array.isArray(sources)) fail(`${directive} must be an array`);
    for (const source of sources) {
      if (typeof source !== 'string' || !CSP_SOURCE.test(source)) fail(`${directive} has an invalid source ${String(source)}`);
    }
    out[directive] = [...new Set(sources)];
  }
  return out;
}

export function underPrefix(path, prefix) {
  // Express routes are case-insensitive by default.
  const normalized = path.toLowerCase();
  const base = prefix.toLowerCase().replace(/\/$/, '');
  return normalized === base || normalized.startsWith(`${base}/`);
}

/** Optional manifests are trusted installed code; a broken manifest fails boot. */
export function createExtensionRegistry({ findTenant = async () => null, currentTenantId = () => null } = {}) {
  const modules = new Map();
  const tenantKey = Symbol('extensionTenant');
  const started = new Map();

  function register(manifest) {
    if (!manifest || !KEY_PATTERN.test(manifest.key)) throw new TypeError('Invalid extension key');
    if (modules.has(manifest.key)) throw new Error(`Duplicate extension: ${manifest.key}`);
    if (manifest.productMode && typeof manifest.productMode !== 'function') throw new TypeError('Invalid productMode provider');
    for (const hook of ['rawBodyRoutes', 'routes']) {
      for (const route of manifest[hook] || []) {
        if (!route.path?.startsWith('/api/') || typeof route.router !== 'function') throw new TypeError(`Invalid ${hook}`);
      }
    }
    if (manifest.platformRoutes !== undefined && (!Array.isArray(manifest.platformRoutes)
      || manifest.platformRoutes.some(route => !route || typeof route.path !== 'string'
        || !route.path.startsWith('/') || typeof route.router !== 'function'
        || (route.bodyLimit !== undefined && parseBodyLimit(route.bodyLimit) === null)))) {
      throw new TypeError('Invalid platformRoutes');
    }
    if (manifest.profileRoutes && typeof manifest.profileRoutes !== 'function') throw new TypeError('Invalid profileRoutes');
    if (manifest.jobs && (typeof manifest.jobs.start !== 'function' || typeof manifest.jobs.stop !== 'function')) {
      throw new TypeError('Jobs require start and stop');
    }
    if (manifest.migrationsDir !== undefined) assertMigrationsDir(manifest.migrationsDir, manifest.key);
    if (manifest.financeSources !== undefined) assertFinanceSources(manifest.financeSources, manifest.key);
    if (manifest.windDownRoutes !== undefined) assertWindDownRoutes(manifest.windDownRoutes, manifest.key);
    if (manifest.goLiveGates !== undefined) assertGoLiveGates(manifest.goLiveGates, manifest.key);
    if (manifest.cspDirectives !== undefined && typeof manifest.cspDirectives !== 'function') {
      throw new TypeError(`Invalid cspDirectives for extension ${manifest.key}: expected a function`);
    }
    if (manifest.rewardPayout !== undefined && typeof manifest.rewardPayout !== 'function') {
      throw new TypeError(`Invalid rewardPayout for extension ${manifest.key}: expected a function`);
    }
    modules.set(manifest.key, manifest);
  }

  async function discover(root) {
    let entries;
    try { entries = await readdir(root, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const directory = join(root, entry.name);
      if (!(await readdir(directory)).includes('module.js')) continue;
      const { default: manifest } = await import(pathToFileURL(join(directory, 'module.js')).href);
      register(manifest);
    }
  }

  const entitled = (tenant, key) => tenant?.entitlements?.modules?.includes(key) === true;

  async function productMode(tenant) {
    for (const [key, manifest] of modules) {
      if (!entitled(tenant, key) || !manifest.productMode) continue;
      const result = await manifest.productMode(tenant);
      if (result == null) continue;
      if (!['custodial', 'noncustodial'].includes(result.mode) || !Array.isArray(result.disabledApiPrefixes)
        || result.disabledApiPrefixes.some(p => typeof p !== 'string' || !p.startsWith('/api/'))) {
        throw new TypeError(`Invalid product mode: ${key}`);
      }
      return { mode: result.mode, disabledApiPrefixes: [...result.disabledApiPrefixes] };
    }
    return custodialProductMode();
  }

  // Cache only for this request: entitlement changes take effect on the next one.
  // With no extensions, CORE retains its no-lookup single-mode fast path.
  async function requestTenant(req) {
    if (!modules.size) return null;
    const id = req.tenant?.id ? String(req.tenant.id) : null;
    if (!req[tenantKey] || req[tenantKey].id !== id) {
      req[tenantKey] = { id, value: Promise.resolve(id ? findTenant(id) : null) };
    }
    return req[tenantKey].value;
  }

  async function productModeInfo(req) {
    const { mode, disabledApiPrefixes } = await productMode(await requestTenant(req));
    return { productMode: mode, disabledApiPrefixes };
  }

  function disabledError() {
    return Object.assign(new Error('Custodial money operations are disabled for this tenant.'), {
      status: 410, code: 'CUSTODIAL_DISABLED',
    });
  }

  async function custodialGate(req, res, next) {
    try {
      const { disabledApiPrefixes } = await productMode(await requestTenant(req));
      if (!disabledApiPrefixes.length) return next();
      const path = String(req.originalUrl ?? req.url ?? req.path ?? '').split('?')[0];
      if (disabledApiPrefixes.some(prefix => underPrefix(path, prefix))) {
        const error = disabledError();
        return res.status(error.status).json({ error: { code: error.code, message: error.message } });
      }
      return next();
    } catch (error) { return next(error); }
  }

  /** Shared by chat services (HTTP and Socket.IO), before any balance mutation. */
  async function assertCustodialMoney(tenantId = currentTenantId()) {
    if (![...modules.values()].some(m => m.productMode)) return;
    const tenant = tenantId ? await findTenant(tenantId) : null;
    if ((await productMode(tenant)).mode === 'noncustodial') throw disabledError();
  }

  /**
   * Where a reward credit of a tenant goes (`services/rewardPayout.js`). `custodial`: CORE credits the
   * platform balance as always. `noncustodial`: the tenant's product mode is noncustodial; `rewardPayout`
   * is the hook of the first installed module (registration order) the tenant is entitled to that
   * declares one, or `null` when none does (CORE then refuses the credit instead of filling a platform
   * balance the player cannot use). Without an installed `productMode` provider no tenant lookup happens.
   * @param {string|null} [tenantId] default: the current tenant (the default tenant in single mode)
   * @returns {Promise<{ mode: 'custodial' } | { mode: 'noncustodial', tenantId: string|null, module: string|null,
   *   rewardPayout: Function|null }>}
   */
  async function rewardPayoutRoute(tenantId = currentTenantId()) {
    if (![...modules.values()].some(m => m.productMode)) return { mode: 'custodial' };
    const tenant = tenantId ? await findTenant(String(tenantId)) : null;
    if ((await productMode(tenant)).mode !== 'noncustodial') return { mode: 'custodial' };
    const id = tenant?._id ? String(tenant._id) : (tenantId ? String(tenantId) : null);
    for (const [key, manifest] of modules) {
      if (manifest.rewardPayout && entitled(tenant, key)) {
        return { mode: 'noncustodial', tenantId: id, module: key, rewardPayout: manifest.rewardPayout };
      }
    }
    return { mode: 'noncustodial', tenantId: id, module: null, rewardPayout: null };
  }

  function mount(app, hook) {
    for (const [key, manifest] of modules) {
      const routes = hook === 'profileRoutes'
        ? (manifest.profileRoutes ? [{ path: '/me', router: manifest.profileRoutes }] : [])
        : manifest[hook] || [];
      for (const { path, router } of routes) {
        if (hook === 'platformRoutes') {
          app.use(`/${key}${path}`, router);
          continue;
        }
        app.use(path, async (req, res, next) => {
          try {
            if (!entitled(await requestTenant(req), key)) return next();
            return router(req, res, next);
          } catch (error) { return next(error); }
        });
      }
    }
  }

  /**
   * JSON body limits that modules declared on their platform routes (`platformRoutes[].bodyLimit`).
   * CORE mounts a JSON parser with this limit for exactly these paths, on the platform host only,
   * before its global 10 kB parser; every other path keeps the global limit.
   * @returns {{ path: string, limit: number }[]} absolute request paths and limits in bytes
   */
  function platformBodyLimits() {
    return [...modules.entries()].flatMap(([key, manifest]) => (manifest.platformRoutes || [])
      .filter(route => route.bodyLimit !== undefined)
      .map(route => ({ path: `/api/platform/modules/${key}${route.path}`, limit: parseBodyLimit(route.bodyLimit) })));
  }

  /**
   * Installed modules that declare a `migrationsDir`, in registration order.
   * The migration runner namespaces their migration names with the module key.
   * @returns {{ key: string, migrationsDir: string }[]}
   */
  function migrationDirs() {
    return [...modules.entries()]
      .filter(([, manifest]) => typeof manifest.migrationsDir === 'string')
      .map(([key, manifest]) => ({ key, migrationsDir: manifest.migrationsDir }));
  }

  /**
   * Finance sources of the installed modules the tenant is entitled to, in registration order.
   * `source` is `<moduleKey>:<sourceKey>`, the storage key of the rows. Without any installed
   * finance source no tenant lookup happens.
   * @param {object|string|null} tenantOrId a lean tenant (`entitlements`) or its id
   * @returns {Promise<{ module: string, key: string, source: string, lookbackDays: number, dailyStats: Function }[]>}
   */
  async function financeSources(tenantOrId) {
    const installed = [...modules.entries()].filter(([, manifest]) => manifest.financeSources?.length);
    if (!installed.length || tenantOrId == null) return [];
    const tenant = typeof tenantOrId === 'object' && tenantOrId.entitlements !== undefined
      ? tenantOrId
      : await findTenant(String(tenantOrId?._id ?? tenantOrId));
    return installed
      .filter(([key]) => entitled(tenant, key))
      .flatMap(([key, manifest]) => manifest.financeSources.map((source) => ({
        module: key,
        key: source.key,
        source: `${key}:${source.key}`,
        lookbackDays: source.lookbackDays ?? 0,
        dailyStats: source.dailyStats,
      })));
  }

  /**
   * Whether a request path stays served while its tenant is `suspended` or `closed`: true only under a
   * `windDownRoutes` prefix of an installed module the tenant is entitled to. CORE's tenant host
   * resolution asks this before refusing the host; the module decides what it serves there.
   * @param {string} path the request path (`req.path` at app level)
   * @param {object|null} tenant a lean tenant with `entitlements`
   * @returns {boolean}
   */
  function windDownRoute(path, tenant) {
    for (const [key, manifest] of modules) {
      if (!manifest.windDownRoutes?.length || !entitled(tenant, key)) continue;
      if (manifest.windDownRoutes.some(prefix => underPrefix(String(path ?? ''), prefix))) return true;
    }
    return false;
  }

  /**
   * Go-live gates of the installed modules the tenant is entitled to, in registration order.
   * `gate` is `<moduleKey>.<gateKey>`, the key CORE's checklist reports it under.
   * @param {object|null} tenant a lean tenant with `entitlements`
   * @returns {{ module: string, key: string, gate: string, evaluate: Function }[]}
   */
  function goLiveGates(tenant) {
    return [...modules.entries()]
      .filter(([key, manifest]) => manifest.goLiveGates?.length && entitled(tenant, key))
      .flatMap(([key, manifest]) => manifest.goLiveGates.map(g => ({
        module: key, key: g.key, gate: `${key}.${g.key}`, evaluate: g.evaluate,
      })));
  }

  /**
   * Content-Security-Policy sources the installed modules the request's tenant is entitled to add,
   * merged in registration order without duplicates. Without an installed module that declares
   * `cspDirectives` no tenant lookup happens and the answer is empty.
   * @param {import('express').Request} req a request after tenant host resolution
   * @returns {Promise<Record<string, string[]>>}
   */
  async function cspDirectives(req) {
    const contributors = [...modules.entries()].filter(([, manifest]) => manifest.cspDirectives);
    if (!contributors.length) return {};
    const tenant = await requestTenant(req);
    const merged = {};
    for (const [key, manifest] of contributors) {
      if (!entitled(tenant, key)) continue;
      const result = await manifest.cspDirectives(tenant);
      if (result == null) continue;
      for (const [directive, sources] of Object.entries(assertCspDirectives(result, key))) {
        const list = (merged[directive] ??= []);
        for (const source of sources) if (!list.includes(source)) list.push(source);
      }
    }
    return merged;
  }

  async function stopJobs() {
    const errors = [];
    for (const [key, { jobs, handle, context }] of [...started].reverse()) {
      started.delete(key);
      try { await jobs.stop(handle, context); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Extension job shutdown failed');
  }

  async function startJobs(context) {
    try {
      for (const [key, { jobs }] of modules) {
        if (!jobs || started.has(key)) continue;
        const handle = await jobs.start(context);
        started.set(key, { jobs, handle, context });
      }
    } catch (error) {
      try { await stopJobs(); } catch (stopError) { throw new AggregateError([error, stopError], 'Extension job startup failed'); }
      throw error;
    }
  }

  return { register, discover, productMode, productModeInfo, custodialGate, assertCustodialMoney,
    mount, startJobs, stopJobs, keys: () => [...modules.keys()], migrationDirs, financeSources, platformBodyLimits,
    windDownRoute, goLiveGates, cspDirectives, rewardPayoutRoute };
}
