/**
 * The two screening layers, each resolved from its own settings on every screening (the stores cache
 * for 30 s) so a settings change (a key rotation, another provider) takes effect without a restart:
 *
 * - `createOperatorScreening({ tenantId, chainId })` — the operator's own provider and credentials
 *   (./settings.js, per tenant). Production without a usable provider refuses every screening.
 * - `createPlatformScreening({ chainId })` — the platform's optional provider, consulted before any
 *   operator's. Unset (`none`): switched off.
 *
 * One service (with its cache) is kept per layer and rebuilt when the layer's settings change.
 * `chainId` is the chain the caller screens for, when it has one (a product module's deployment); CORE's
 * custodial crypto passes none.
 */
import { createHash } from 'node:crypto';
import { loadScreeningConfig } from './config.js';
import { createScreeningService } from './index.js';
import { operatorScreeningStore, platformScreeningStore } from './settings.js';

function createLayer({ load, configFor, deps, scope }) {
  let built = null;
  let builtKey = null;
  async function current() {
    const settings = await load();
    const key = createHash('sha256').update(JSON.stringify(settings ?? {})).digest('hex');
    if (key !== builtKey) {
      built = createScreeningService(configFor(settings), { ...deps, scope });
      builtKey = key;
    }
    return built;
  }
  return {
    scope,
    current,
    async screen(wallet) { return (await current()).screen(wallet); },
    async assess(wallet) { return (await current()).assess(wallet); },
    /** Whether the current provider can screen addresses of `kind` ('evm' | 'tron'). */
    async supports(kind) { return (await current()).supports(kind); },
  };
}

/**
 * @param {object} input
 * @param {any} input.tenantId — the operator (the default tenant in single mode)
 * @param {number|null} [input.chainId] — the caller's chain, if any
 * @param {object} [input.store] — createOperatorScreeningStore()
 * @param {Record<string, string|undefined>} [input.env] — the platform's environment
 * @param {object} [input.deps] — createScreeningService deps (fetch, log, nowMs, provider)
 */
export function createOperatorScreening({ tenantId, chainId = null, store = operatorScreeningStore(), env = process.env, deps = {} }) {
  const tid = tenantId ? String(tenantId) : null;
  return createLayer({
    scope: `tenant=${tid ?? '-'}`,
    load: () => store.getAll({ tenantId: tid, brandId: null }),
    configFor: (settings) => loadScreeningConfig({ settings, env, chainId, label: 'operator' }),
    deps: { env, ...deps },
  });
}

/**
 * @param {object} [input]
 * @param {number|null} [input.chainId] — the caller's chain, if any (the demo override is per chain)
 * @param {object} [input.store] — createPlatformScreeningStore()
 * @param {Record<string, string|undefined>} [input.env]
 * @param {object} [input.deps]
 */
export function createPlatformScreening({ chainId = null, store = platformScreeningStore(), env = process.env, deps = {} } = {}) {
  return createLayer({
    scope: 'platform',
    load: () => store.getAll({ tenantId: null, brandId: null }),
    configFor: (settings) => loadScreeningConfig({ settings, env, chainId, optional: true, label: 'platform' }),
    deps: { env, ...deps },
  });
}
