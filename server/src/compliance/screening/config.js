/**
 * Wallet screening configuration (sanctions / blockchain-analytics provider).
 *
 * Pure: reads only what it is given and imports nothing outside Node and this folder, so it can be tested
 * without the server's dependencies.
 *
 * Two sources (docs/product/14-compliance-policy.md, "Wallet screening"):
 * - `settings`: what one screening layer uses — an operator's own (per tenant, `./settings.js`, secrets
 *   encrypted in the tenant's settings, never the environment in multi mode) or the platform's optional
 *   layer (platform settings). Fields: `provider`, `apiKey`, `apiSecret`, `baseUrl`, `chain`,
 *   `reviewAction`, `ellipticReviewScore`, `ellipticBlockScore`, `oracleChainId`, `rpcUrl`.
 * - `env`: what the platform decides for every layer: `NODE_ENV`, `SCREENING_ALLOW_MOCK_IN_PRODUCTION`,
 *   `SCREENING_TIMEOUT_MS`, `SCREENING_CACHE_TTL_SECONDS`, `SCREENING_CACHE_MAX`, `SCREENING_FAIL_MODE`
 *   (development only), `SCREENING_ORACLE_CHAIN_ID` and `SCREENING_ORACLE_RPC_URLS` (the Sanctions Oracle's
 *   chain and the platform's JSON-RPC URL per chain, `<chainId>=<url>,…`).
 *
 * Provider by default: in production an operator layer with no provider set uses the Chainalysis Sanctions
 * Oracle (`chainalysis-oracle`, an on-chain read, no vendor account); it still needs an RPC URL for the
 * oracle's chain, else the layer is misconfigured. Outside production the default is the mock.
 *
 * Safety rules enforced here:
 * - The mock provider (a static red list) is for development, tests and testnet demos only. With
 *   NODE_ENV=production and the provider `mock`, the layer is *misconfigured*: it refuses every screening
 *   until a real provider is configured.
 * - The only way to run the mock in production is the platform's explicit demo override
 *   `SCREENING_ALLOW_MOCK_IN_PRODUCTION=testnet-demo`, honoured only when the layer's chain (`chainId`, given
 *   by the caller) is a known testnet. On any other chain, or with no chain, it is ignored.
 * - A provider failure (error, timeout, unexpected answer) refuses the screening (fail closed).
 *   `SCREENING_FAIL_MODE=open` exists for local development only and is ignored in production.
 * - A malformed setting never throws (an operator's bad value must not take anything else down): it makes
 *   the layer misconfigured, which refuses screening only.
 */
import { sanctionsOracleAddress, SANCTIONS_ORACLE_ADDRESSES } from './providers/oracleAddresses.js';

/** Chains on which the mock-in-production demo override may be honoured. */
export const TESTNET_CHAIN_IDS = Object.freeze([
  421614, // Arbitrum Sepolia
  11155111, // Ethereum Sepolia
  31337, // anvil / hardhat (local tests)
]);

/** The value `SCREENING_ALLOW_MOCK_IN_PRODUCTION` must hold, word for word. */
export const MOCK_OVERRIDE_VALUE = 'testnet-demo';

export const PROVIDERS = Object.freeze(['mock', 'chainalysis-oracle', 'chainalysis-sanctions', 'chainalysis-risk', 'trm', 'elliptic']);
/**
 * The address kinds (./address.js) each provider can screen: the vendors' declared chain support. A layer
 * asked about an address its provider cannot screen answers `SCREENING_UNSUPPORTED_CHAIN` instead of
 * calling the vendor (./index.js); what that means for the request is the policy's `walletScreening.tron`
 * (./guard.js). The Sanctions Oracle is an EVM contract and reads EVM addresses only. The keyed vendors
 * screen TRON as well (TRM: `chain: tron`; Chainalysis and Elliptic take the address and detect the
 * network): CONFIRM against each vendor's current coverage list before go-live. The mock checks any address
 * against its red list.
 */
export const PROVIDER_ADDRESS_KINDS = Object.freeze({
  mock: Object.freeze(['evm', 'tron']),
  'chainalysis-oracle': Object.freeze(['evm']),
  'chainalysis-sanctions': Object.freeze(['evm', 'tron']),
  'chainalysis-risk': Object.freeze(['evm', 'tron']),
  trm: Object.freeze(['evm', 'tron']),
  elliptic: Object.freeze(['evm', 'tron']),
});

/** Whether `provider` declares support for addresses of `kind` (false for an unknown provider). */
export function providerSupports(provider, kind) {
  return Boolean(PROVIDER_ADDRESS_KINDS[provider]?.includes(kind));
}

/** A layer that may be switched off (the platform's optional layer) uses `none`. */
export const NO_PROVIDER = 'none';
/** The production default of an operator layer. */
export const DEFAULT_PRODUCTION_PROVIDER = 'chainalysis-oracle';
/** The oracle's chain when nothing else is set: Arbitrum One. */
export const DEFAULT_ORACLE_CHAIN_ID = 42161;

/** Providers that call a vendor API with a key (the oracle and the mock need none). */
const KEYED = Object.freeze(['chainalysis-sanctions', 'chainalysis-risk', 'trm', 'elliptic']);

const DEFAULTS = Object.freeze({
  timeoutMs: 5000,
  cacheTtlSeconds: 900, // 15 min
  cacheMax: 10_000,
  reviewAction: 'deny',
  failMode: 'closed',
});

/** Provider base URLs (documented public endpoints; confirm against the vendor's current docs). */
export const DEFAULT_BASE_URLS = Object.freeze({
  'chainalysis-sanctions': 'https://public.chainalysis.com',
  'chainalysis-risk': 'https://api.chainalysis.com',
  trm: 'https://api.trmlabs.com',
  elliptic: 'https://aml-api.elliptic.co',
});

const str = (obj, name) => {
  const raw = obj?.[name];
  return raw === undefined || raw === null ? '' : String(raw).trim();
};

/** Platform-wide numbers: a malformed value throws (the platform's own configuration error, at boot). */
function positiveInt(env, name, fallback) {
  const raw = str(env, name);
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/**
 * `SCREENING_ORACLE_RPC_URLS`: `<chainId>=<url>` pairs, comma separated. Throws on a malformed entry (the
 * platform's own configuration error).
 * @returns {Map<number, string>}
 */
export function parseOracleRpcUrls(raw) {
  const out = new Map();
  for (const part of String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const at = part.indexOf('=');
    const id = Number(part.slice(0, at));
    const url = part.slice(at + 1).trim();
    if (at <= 0 || !Number.isInteger(id) || id <= 0 || !url) throw new Error(`SCREENING_ORACLE_RPC_URLS: invalid entry (expected <chainId>=<url>)`);
    out.set(id, url);
  }
  return out;
}

/**
 * @param {object} input
 * @param {Record<string, string|undefined>} [input.settings] — the layer's settings (see above)
 * @param {Record<string, string|undefined>} [input.env] — the platform's environment
 * @param {number|null} [input.chainId] — the chain the layer screens for, when the caller has one (the demo
 *   override is judged on it); null for custodial money
 * @param {boolean} [input.optional] — an unset provider switches the layer off (`none`) instead of meaning
 *   the default (the platform's layer)
 * @param {string} [input.label] — for messages: 'operator' or 'platform'
 * @returns {{
 *   provider: string, production: boolean, chainId: number|null,
 *   apiKey: string, apiSecret: string, baseUrl: string, chain: string,
 *   oracleChainId: number|null, rpcUrl: string,
 *   timeoutMs: number, cacheTtlSeconds: number, cacheMax: number,
 *   reviewAction: 'deny'|'allow', failMode: 'closed'|'open',
 *   ellipticReviewScore: number, ellipticBlockScore: number,
 *   mockOverride: boolean, misconfigured: string|null, warnings: string[],
 * }}
 *   `misconfigured` set: the layer refuses every screening and logs this reason.
 */
export function loadScreeningConfig({ settings = {}, env = process.env, chainId = null, optional = false, label = 'operator' } = {}) {
  const production = str(env, 'NODE_ENV') === 'production';
  const warnings = [];
  let misconfigured = null;
  let mockOverride = false;
  const fail = (reason) => { misconfigured ??= `${label} screening: ${reason}`; };

  const chain = chainId !== null && chainId !== '' && Number.isInteger(Number(chainId)) ? Number(chainId) : null;
  const override = str(env, 'SCREENING_ALLOW_MOCK_IN_PRODUCTION');
  const overrideApplies = override === MOCK_OVERRIDE_VALUE && chain !== null && TESTNET_CHAIN_IDS.includes(chain);

  const providerRaw = str(settings, 'provider').toLowerCase();
  let provider = providerRaw;
  if (!provider) {
    if (optional) provider = NO_PROVIDER;
    // The testnet demo keeps the mock when nothing is chosen; production otherwise reads the oracle.
    else provider = production && !overrideApplies ? DEFAULT_PRODUCTION_PROVIDER : 'mock';
  }
  if (providerRaw && providerRaw !== NO_PROVIDER && !PROVIDERS.includes(providerRaw)) fail(`provider must be one of ${PROVIDERS.join(', ')}`);
  if (providerRaw === NO_PROVIDER && !optional) fail(`provider "${NO_PROVIDER}" is not allowed here`);

  let failMode = str(env, 'SCREENING_FAIL_MODE').toLowerCase() || DEFAULTS.failMode;
  if (!['closed', 'open'].includes(failMode)) throw new Error('SCREENING_FAIL_MODE must be one of closed, open');
  if (production && failMode === 'open') {
    warnings.push('SCREENING_FAIL_MODE=open is ignored in production: screening fails closed');
    failMode = 'closed';
  }

  if (provider === 'mock' && production) {
    if (overrideApplies) {
      mockOverride = true;
      warnings.push(`MOCK SCREENING IN PRODUCTION (${label}, SCREENING_ALLOW_MOCK_IN_PRODUCTION=${MOCK_OVERRIDE_VALUE}, `
        + `chain ${chain}): wallets are checked against a static red list only. Testnet demo only — never for real money.`);
    } else if (override) {
      fail(`SCREENING_ALLOW_MOCK_IN_PRODUCTION is honoured only as "${MOCK_OVERRIDE_VALUE}" on a testnet `
        + `(chain one of ${TESTNET_CHAIN_IDS.join(', ')}); got chain ${chain ?? 'unset'}. Configure a real provider.`);
    } else {
      fail('the mock provider is not allowed with NODE_ENV=production. Configure a real screening provider.');
    }
  }

  const apiKey = str(settings, 'apiKey');
  const apiSecret = str(settings, 'apiSecret');
  if (KEYED.includes(provider) && !apiKey) fail(`provider ${provider} needs an API key`);
  if (provider === 'elliptic' && !apiSecret) fail('provider elliptic needs an API secret');

  const baseUrl = str(settings, 'baseUrl') || DEFAULT_BASE_URLS[provider] || '';
  const checkUrl = (value, what) => {
    let parsed = null;
    try { parsed = new URL(value); } catch { fail(`${what} is not a valid URL`); return; }
    if (!['https:', 'http:'].includes(parsed.protocol)) fail(`${what} must be http(s)`);
    else if (production && parsed.protocol !== 'https:') fail(`${what} must be https in production`);
  };
  if (KEYED.includes(provider) && baseUrl) checkUrl(baseUrl, 'baseUrl');

  // The Sanctions Oracle: which chain it is read on and through which RPC.
  let oracleChainId = null;
  let rpcUrl = '';
  if (provider === 'chainalysis-oracle') {
    const rawChain = str(settings, 'oracleChainId') || str(env, 'SCREENING_ORACLE_CHAIN_ID');
    oracleChainId = rawChain ? Number(rawChain) : DEFAULT_ORACLE_CHAIN_ID;
    if (!Number.isInteger(oracleChainId) || oracleChainId <= 0) {
      fail('oracleChainId must be a chain id');
      oracleChainId = null;
    } else if (!sanctionsOracleAddress(oracleChainId)) {
      fail(`no Chainalysis Sanctions Oracle is known on chain ${oracleChainId} (known: ${Object.keys(SANCTIONS_ORACLE_ADDRESSES).join(', ')}). `
        + 'Set oracleChainId to one of those or choose another provider.');
    }
    rpcUrl = str(settings, 'rpcUrl');
    if (!rpcUrl && oracleChainId) rpcUrl = parseOracleRpcUrls(str(env, 'SCREENING_ORACLE_RPC_URLS')).get(oracleChainId) || '';
    if (!rpcUrl) fail(`provider chainalysis-oracle needs an RPC URL for chain ${oracleChainId ?? 'unset'} (setting rpcUrl or SCREENING_ORACLE_RPC_URLS)`);
    else checkUrl(rpcUrl, 'rpcUrl');
  }

  const reviewAction = str(settings, 'reviewAction').toLowerCase() || DEFAULTS.reviewAction;
  if (!['deny', 'allow'].includes(reviewAction)) fail('reviewAction must be deny or allow');
  const score = (name, fallback) => {
    const raw = str(settings, name);
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) { fail(`${name} must be a number`); return fallback; }
    return n;
  };

  return {
    provider,
    production,
    chainId: chain,
    apiKey,
    apiSecret,
    baseUrl,
    // The network name the vendor expects for an EVM address (TRM: `chain`). Confirm per vendor.
    chain: str(settings, 'chain') || 'arbitrum',
    oracleChainId,
    rpcUrl,
    timeoutMs: positiveInt(env, 'SCREENING_TIMEOUT_MS', DEFAULTS.timeoutMs),
    cacheTtlSeconds: positiveInt(env, 'SCREENING_CACHE_TTL_SECONDS', DEFAULTS.cacheTtlSeconds),
    cacheMax: positiveInt(env, 'SCREENING_CACHE_MAX', DEFAULTS.cacheMax),
    reviewAction: reviewAction === 'allow' ? 'allow' : 'deny',
    failMode,
    // Elliptic returns a 0–10 risk score; these are starting points to be set with the compliance officer.
    ellipticReviewScore: score('ellipticReviewScore', 5),
    ellipticBlockScore: score('ellipticBlockScore', 8),
    mockOverride,
    misconfigured,
    warnings,
  };
}
