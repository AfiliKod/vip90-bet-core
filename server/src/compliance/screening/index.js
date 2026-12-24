/**
 * Wallet screening service: the provider factory, a TTL cache and the fail-closed rule. Pure apart from
 * `fetch`: imports only Node built-ins and this folder.
 *
 * One service per screening layer — an operator's own (one per tenant) and the platform's optional layer
 * (./layers.js). Each has its own provider, credentials and cache.
 *
 * `screen(address)` answers a normalised result:
 *   `{ decision: 'clear'|'review'|'blocked', reasons: string[], providerRef: string|null,
 *      screenedAt: ISO 8601 string, provider: string }`
 * or throws `503 SCREENING_UNAVAILABLE` when no trustworthy answer exists (provider error or timeout, an
 * answer in an unexpected shape, an address the provider cannot screen, or a misconfigured layer). Callers
 * that gate money let that error through: the request is refused until screening works again, and nothing
 * is revoked or reversed because of an outage.
 *
 * or throws `503 SCREENING_UNSUPPORTED_CHAIN` when the layer's provider does not declare the address's kind
 * (`PROVIDER_ADDRESS_KINDS`, ./config.js); the vendor is not called.
 *
 * `assess(address)` → `{ allow, result }`: `blocked` denies; `review` denies unless the layer's
 * `reviewAction` is `allow`. A layer with no provider (`none`) allows without asking anyone.
 *
 * Addresses: EVM (`0x…`) and TRON (`T…`), see ./address.js; anything else is `400 BAD_REQUEST`.
 */
import { NO_PROVIDER, PROVIDER_ADDRESS_KINDS } from './config.js';
import { normaliseAddress, addressKind } from './address.js';
import { createTtlCache } from './cache.js';
import { createMockProvider } from './mockProvider.js';
import { createChainalysisSanctionsProvider, createChainalysisRiskProvider } from './providers/chainalysis.js';
import { createChainalysisOracleProvider } from './providers/oracle.js';
import { createTrmProvider } from './providers/trm.js';
import { createEllipticProvider } from './providers/elliptic.js';

export const DECISIONS = Object.freeze(['clear', 'review', 'blocked']);
export const SCREENING_UNAVAILABLE = 'SCREENING_UNAVAILABLE';
export const SCREENING_DENIED = 'SCREENING_DENIED';
export const SCREENING_UNSUPPORTED_CHAIN = 'SCREENING_UNSUPPORTED_CHAIN';

/** The error every gated path surfaces when screening cannot answer (fail closed). */
export function screeningUnavailable(message = 'wallet screening is unavailable') {
  return Object.assign(new Error(message), { status: 503, code: SCREENING_UNAVAILABLE });
}

/**
 * The layer's provider cannot screen addresses of this kind (e.g. the EVM-only Sanctions Oracle and a TRON
 * address). Status 503 like `SCREENING_UNAVAILABLE`, so a caller that does not know the code fails closed;
 * the guard (./guard.js) decides per policy whether the request goes on.
 */
export function screeningUnsupportedChain(provider, kind) {
  return Object.assign(new Error(`screening provider ${provider} cannot screen ${kind} addresses`), {
    status: 503, code: SCREENING_UNSUPPORTED_CHAIN, provider, kind,
  });
}

/** The refusal of a screened-out wallet: `403 SCREENING_DENIED`, message `SCREENING_DENIED`, no details. */
export function screeningDenied() {
  return Object.assign(new Error(SCREENING_DENIED), { status: 403, code: SCREENING_DENIED });
}

/**
 * The vendor adapter for `cfg.provider`.
 * @param {ReturnType<import('./config.js').loadScreeningConfig>} cfg
 * @param {{ fetch?: typeof fetch, env?: object }} [deps]
 */
export function createProvider(cfg, deps = {}) {
  switch (cfg.provider) {
    case 'mock': return createMockProvider({ env: deps.env ?? process.env });
    case 'chainalysis-oracle': return createChainalysisOracleProvider(cfg, deps);
    case 'chainalysis-sanctions': return createChainalysisSanctionsProvider(cfg, deps);
    case 'chainalysis-risk': return createChainalysisRiskProvider(cfg, deps);
    case 'trm': return createTrmProvider(cfg, deps);
    case 'elliptic': return createEllipticProvider(cfg, deps);
    default: throw new Error(`unknown screening provider ${cfg.provider}`);
  }
}

/**
 * Whether a screening result lets money through. Accepts the normalised result and, for injected test
 * screeners, the `{ blocked, reason? }` shape.
 * @returns {'allow'|'deny'}
 */
export function verdictOf(result, { reviewAction = 'deny' } = {}) {
  if (!result || typeof result !== 'object') return 'deny';
  if (typeof result.decision === 'string') {
    if (result.decision === 'clear') return 'allow';
    if (result.decision === 'review') return reviewAction === 'allow' ? 'allow' : 'deny';
    return 'deny';
  }
  if (typeof result.blocked === 'boolean') return result.blocked ? 'deny' : 'allow';
  return 'deny';
}

const consoleLog = {
  info: (...a) => console.log(...a),
  warn: (...a) => console.warn(...a),
  error: (...a) => console.error(...a),
};

/**
 * @param {ReturnType<import('./config.js').loadScreeningConfig>} cfg
 * @param {object} [deps]
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.nowMs]
 * @param {{ info: Function, warn: Function, error: Function }} [deps.log]
 * @param {Record<string, string|undefined>} [deps.env] — the mock's SCREENING_DENYLIST
 * @param {object} [deps.provider] — an adapter to use instead of `createProvider(cfg)` (tests)
 * @param {string} [deps.scope] — log prefix detail, e.g. `tenant=<id>` or `platform`
 */
export function createScreeningService(cfg, {
  fetch: fetchImpl = globalThis.fetch, nowMs = () => Date.now(), log = consoleLog, env = process.env, provider, scope = '',
} = {}) {
  const tag = scope ? `[screening ${scope}]` : '[screening]';
  for (const w of cfg.warnings || []) log.warn(`${tag} ${w}`);
  let misconfigured = cfg.misconfigured;
  const disabled = !misconfigured && cfg.provider === NO_PROVIDER;
  let adapter = null;
  if (!misconfigured && !disabled) {
    try {
      adapter = provider || createProvider(cfg, { fetch: fetchImpl, env });
    } catch (e) {
      misconfigured = `${cfg.provider}: ${e?.message || e}`;
    }
  }
  if (misconfigured) {
    log.error(`${tag} REFUSING ALL SCREENING: ${misconfigured} `
      + 'Every request gated by wallet screening is refused (503) until this is fixed.');
  }
  // The kinds this layer's provider declares (an injected test adapter may declare its own).
  const kinds = adapter?.addressKinds ?? PROVIDER_ADDRESS_KINDS[cfg.provider] ?? null;
  const unsupported = (kind) => !disabled && Array.isArray(kinds) && !kinds.includes(kind);
  const cache = createTtlCache({ ttlSeconds: cfg.cacheTtlSeconds, max: cfg.cacheMax, now: nowMs });
  const inflight = new Map();
  let misconfiguredLoggedAt = 0;

  const stamp = (r, providerName) => ({
    decision: r.decision,
    reasons: Array.isArray(r.reasons) ? r.reasons.map(String) : [],
    providerRef: r.providerRef === undefined || r.providerRef === null ? null : String(r.providerRef),
    screenedAt: new Date(nowMs()).toISOString(),
    provider: providerName,
  });

  async function ask(wallet, kind) {
    let raw;
    try {
      raw = await adapter.screen(wallet, { kind });
      if (!raw || !DECISIONS.includes(raw.decision)) throw new Error(`${adapter.name}: the adapter returned no valid decision`);
    } catch (e) {
      if (cfg.failMode === 'open' && !cfg.production) {
        log.warn(`${tag} provider ${adapter.name} failed, allowed because SCREENING_FAIL_MODE=open (development only):`, e?.message || e);
        return stamp({ decision: 'clear', reasons: ['PROVIDER_UNAVAILABLE_FAIL_OPEN'], providerRef: null }, adapter.name);
      }
      log.error(`${tag} provider ${adapter.name} failed, screening refused (fail closed):`, e?.message || e);
      throw screeningUnavailable();
    }
    const result = stamp(raw, adapter.name);
    cache.set(wallet, result);
    if (result.decision !== 'clear') {
      log.warn(`${tag} ${result.decision} wallet=${wallet} provider=${result.provider} reasons=${result.reasons.join(',') || '-'} ref=${result.providerRef ?? '-'}`);
    }
    return result;
  }

  /**
   * @param {string} address
   * @returns {Promise<{ decision: 'clear'|'review'|'blocked', reasons: string[], providerRef: string|null, screenedAt: string, provider: string }>}
   */
  async function screen(address) {
    if (misconfigured) {
      // A provider that could not screen this address anyway: the chain is the answer, not the configuration.
      const k = addressKind(address);
      if (k && unsupported(k)) throw screeningUnsupportedChain(cfg.provider, k);
      if (nowMs() - misconfiguredLoggedAt > 60_000) {
        misconfiguredLoggedAt = nowMs();
        log.error(`${tag} screening refused: ${misconfigured}`);
      }
      throw screeningUnavailable('wallet screening is not configured');
    }
    const { kind, address: wallet } = normaliseAddress(address);
    if (disabled) return stamp({ decision: 'clear', reasons: ['NO_PROVIDER'], providerRef: null }, NO_PROVIDER);
    if (unsupported(kind)) throw screeningUnsupportedChain(adapter?.name ?? cfg.provider, kind);
    const cached = cache.get(wallet);
    if (cached) return cached;
    if (inflight.has(wallet)) return inflight.get(wallet);
    const pending = ask(wallet, kind).finally(() => inflight.delete(wallet));
    inflight.set(wallet, pending);
    return pending;
  }

  async function assess(address) {
    const result = await screen(address);
    return { allow: verdictOf(result, { reviewAction: cfg.reviewAction }) === 'allow', result };
  }

  return {
    name: adapter?.name ?? cfg.provider,
    enabled: !disabled,
    misconfigured,
    reviewAction: cfg.reviewAction,
    failMode: cfg.failMode,
    /** Whether this layer can screen addresses of `kind` (a switched-off layer: every kind, it asks nobody). */
    supports: (kind) => !unsupported(kind),
    screen,
    assess,
    /** Drops a cached result, e.g. after a manual review cleared the wallet. */
    forget: (address) => {
      try { cache.delete(normaliseAddress(address).address); } catch { /* not an address: nothing cached */ }
    },
  };
}
