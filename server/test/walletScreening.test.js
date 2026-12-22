// Wallet screening (CORE): config (mock refused in production, the oracle as the production default), the
// provider factory, the vendor adapters and the on-chain oracle against a stubbed fetch / RPC (never a real network
// call), the cache and fail-closed behaviour, the policy rule. Pure: no database (walletScreeningTenancy.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadScreeningConfig, MOCK_OVERRIDE_VALUE, PROVIDERS, PROVIDER_ADDRESS_KINDS, providerSupports,
} from '../src/compliance/screening/config.js';
import {
  createScreeningService, createProvider, verdictOf, SCREENING_UNAVAILABLE, SCREENING_UNSUPPORTED_CHAIN,
} from '../src/compliance/screening/index.js';
import { layerTronCapability } from '../src/compliance/screening/tron.js';
import { createTtlCache } from '../src/compliance/screening/cache.js';
import { createChainalysisSanctionsProvider, createChainalysisRiskProvider } from '../src/compliance/screening/providers/chainalysis.js';
import { createTrmProvider } from '../src/compliance/screening/providers/trm.js';
import { createEllipticProvider, ellipticSignature } from '../src/compliance/screening/providers/elliptic.js';
import {
  createChainalysisOracleProvider, isSanctionedCallData, IS_SANCTIONED_SELECTOR,
} from '../src/compliance/screening/providers/oracle.js';
import { SANCTIONS_ORACLE_ADDRESSES } from '../src/compliance/screening/providers/oracleAddresses.js';
import { normaliseAddress } from '../src/compliance/screening/address.js';
import { mergeRules, normalizeRules } from '../src/compliance/rules.js';

const WALLET = '0x' + 'a1'.repeat(20);
const DENYLISTED = '0x000000000000000000000000000000000000dEaD';
const quiet = { info() {}, warn() {}, error() {} };

/** A fetch stub: records calls, answers with `respond(url, init)` → { status, body } | throws. */
function stubFetch(respond) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    const out = await respond(String(url), init);
    const text = out.body === undefined ? '' : (typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
    return { status: out.status ?? 200, text: async () => text };
  };
  fn.calls = calls;
  return fn;
}

const rejects = (promise) => promise.then(() => null, (e) => e);

// ── config ──────────────────────────────────────────────────────────────────
// `settings`: the layer's own (operator per tenant, or platform); `env`: the platform's.

const load = (settings = {}, env = {}, chainId = null, extra = {}) => loadScreeningConfig({ settings, env, chainId, ...extra });
const PROD = { NODE_ENV: 'production' };

test('config: outside production an unset provider is the mock', () => {
  const cfg = load();
  assert.equal(cfg.provider, 'mock');
  assert.equal(cfg.misconfigured, null);
  assert.equal(cfg.failMode, 'closed');
});

test('config: production with the provider unset is the Sanctions Oracle; it needs an RPC URL; the mock is refused', () => {
  const unset = load({}, PROD);
  assert.equal(unset.provider, 'chainalysis-oracle');
  assert.equal(unset.oracleChainId, 42161);
  assert.match(unset.misconfigured, /needs an RPC URL for chain 42161/);
  const ok = load({}, { ...PROD, SCREENING_ORACLE_RPC_URLS: '42161=https://rpc.example.test/arb' });
  assert.equal(ok.misconfigured, null);
  assert.equal(ok.rpcUrl, 'https://rpc.example.test/arb');
  // The operator's own RPC URL wins over the platform's map.
  assert.equal(load({ rpcUrl: 'https://own.example.test' }, { ...PROD, SCREENING_ORACLE_RPC_URLS: '42161=https://rpc.example.test/arb' }).rpcUrl, 'https://own.example.test');
  assert.match(load({ provider: 'mock' }, PROD).misconfigured, /not allowed/);
});

test('config: the oracle is refused on a chain without an entry, and needs https in production', () => {
  const sepolia = load({ provider: 'chainalysis-oracle', oracleChainId: '421614', rpcUrl: 'https://rpc.example.test' });
  assert.match(sepolia.misconfigured, /no Chainalysis Sanctions Oracle is known on chain 421614/);
  assert.match(load({ provider: 'chainalysis-oracle', oracleChainId: 'x', rpcUrl: 'https://r.test' }).misconfigured, /oracleChainId/);
  assert.match(load({ rpcUrl: 'http://rpc.example.test' }, PROD).misconfigured, /https in production/);
  assert.throws(() => load({ provider: 'chainalysis-oracle' }, { SCREENING_ORACLE_RPC_URLS: 'garbage' }), /SCREENING_ORACLE_RPC_URLS/);
  assert.equal(load({ provider: 'chainalysis-oracle' }, { SCREENING_ORACLE_CHAIN_ID: '42161', SCREENING_ORACLE_RPC_URLS: '1=https://a.test,42161=https://b.test' }).rpcUrl, 'https://b.test');
});

test('config: the demo override is honoured only with the exact value on a testnet chain', () => {
  const env = { ...PROD, SCREENING_ALLOW_MOCK_IN_PRODUCTION: MOCK_OVERRIDE_VALUE };
  const ok = load({}, env, 421614);
  assert.equal(ok.misconfigured, null);
  assert.equal(ok.mockOverride, true);
  assert.ok(ok.warnings.some((w) => /MOCK SCREENING IN PRODUCTION/.test(w)));
  // Arbitrum One: refused even with the override.
  const mainnet = load({}, env, 42161);
  assert.ok(mainnet.misconfigured);
  assert.equal(mainnet.mockOverride, false);
  // No chain known: refused.
  assert.ok(load({}, env, null).misconfigured);
  // A sloppy value ("true") is not the override.
  assert.ok(load({}, { ...PROD, SCREENING_ALLOW_MOCK_IN_PRODUCTION: 'true' }, 421614).misconfigured);
});

test('config: a real provider needs its key; elliptic also its secret; production needs https', () => {
  assert.match(load({ provider: 'trm' }).misconfigured, /API key/);
  assert.match(load({ provider: 'elliptic', apiKey: 'k' }).misconfigured, /API secret/);
  const prod = load({ provider: 'trm', apiKey: 'k' }, PROD);
  assert.equal(prod.misconfigured, null);
  assert.equal(prod.baseUrl, 'https://api.trmlabs.com');
  assert.match(load({ provider: 'trm', apiKey: 'k', baseUrl: 'http://x.test' }, PROD).misconfigured, /https/);
  assert.throws(() => load({}, { SCREENING_TIMEOUT_MS: '-1' }), /positive integer/);
});

test('config: an operator\'s malformed setting never throws (its stack stays up), it refuses screening', () => {
  assert.match(load({ provider: 'acme' }).misconfigured, /provider must be one of/);
  assert.match(load({ provider: 'trm', apiKey: 'k', baseUrl: 'not a url' }).misconfigured, /baseUrl/);
  assert.match(load({ reviewAction: 'maybe' }).misconfigured, /reviewAction/);
  assert.match(load({ provider: 'none' }).misconfigured, /not allowed here/);
});

test('config: the platform layer is optional — unset is off, `none` is off, mock still guarded', () => {
  assert.equal(load({}, PROD, null, { optional: true }).provider, 'none');
  assert.equal(load({}, PROD, null, { optional: true }).misconfigured, null);
  assert.equal(load({ provider: 'none' }, PROD, null, { optional: true }).misconfigured, null);
  assert.ok(load({ provider: 'mock' }, PROD, 42161, { optional: true }).misconfigured);
});

test('config: fail mode open is ignored in production', () => {
  const cfg = load({ provider: 'trm', apiKey: 'k' }, { ...PROD, SCREENING_FAIL_MODE: 'open' });
  assert.equal(cfg.failMode, 'closed');
  assert.ok(cfg.warnings.length > 0);
});

// ── factory ────────────────────────────────────────────────────────────────

test('factory: each provider name builds its adapter', () => {
  const base = { apiKey: 'k', apiSecret: Buffer.from('s').toString('base64'), baseUrl: 'https://x.test', timeoutMs: 1000, chain: 'arbitrum', ellipticReviewScore: 5, ellipticBlockScore: 8 };
  for (const provider of ['mock', 'chainalysis-sanctions', 'chainalysis-risk', 'trm', 'elliptic']) {
    assert.equal(createProvider({ ...base, provider }).name, provider);
  }
  assert.equal(createProvider({ ...base, provider: 'chainalysis-oracle', oracleChainId: 42161, rpcUrl: 'https://r.test' }).name, 'chainalysis-oracle');
  assert.throws(() => createProvider({ ...base, provider: 'chainalysis-oracle', oracleChainId: 421614, rpcUrl: 'https://r.test' }), /no Sanctions Oracle is known on chain 421614/);
  assert.throws(() => createProvider({ ...base, provider: 'nope' }), /unknown/);
});

test('mock refused in production: every screening fails closed with 503 SCREENING_UNAVAILABLE', async () => {
  const errors = [];
  const svc = createScreeningService(load({ provider: 'mock' }, PROD, 42161), { log: { ...quiet, error: (m) => errors.push(m) } });
  assert.ok(svc.misconfigured);
  const e = await rejects(svc.screen(WALLET));
  assert.equal(e?.status, 503);
  assert.equal(e?.code, SCREENING_UNAVAILABLE);
  assert.ok(errors.some((m) => /REFUSING ALL SCREENING/.test(m)));
});

test('mock with the testnet demo override screens its red list only', async () => {
  const svc = createScreeningService(load({}, { ...PROD, SCREENING_ALLOW_MOCK_IN_PRODUCTION: MOCK_OVERRIDE_VALUE }, 421614), { log: quiet, env: {} });
  assert.equal((await svc.screen(WALLET)).decision, 'clear');
  assert.equal((await svc.screen(DENYLISTED)).decision, 'blocked');
  const extra = createScreeningService(load(), { log: quiet, env: { SCREENING_DENYLIST: WALLET } });
  assert.deepEqual((await extra.screen(WALLET.toUpperCase().replace('0X', '0x'))).reasons, ['SANCTIONED_ADDRESS']);
});

test('a layer with no provider allows without asking anyone', async () => {
  const svc = createScreeningService(load({}, PROD, null, { optional: true }), { log: quiet, fetch: () => { throw new Error('no call expected'); } });
  assert.equal(svc.enabled, false);
  assert.deepEqual(await svc.assess(WALLET).then((a) => [a.allow, a.result.provider]), [true, 'none']);
});

// ── service: cache, fail closed ────────────────────────────────────────────

const cfgFor = (over = {}) => ({ ...load(), ...over });

test('results are normalised and cached; errors are not cached', async () => {
  let t = 1_000_000;
  let calls = 0;
  let fail = true;
  const provider = {
    name: 'fake',
    async screen() {
      calls++;
      if (fail) throw new Error('boom');
      return { decision: 'review', reasons: ['X'], providerRef: 42 };
    },
  };
  const svc = createScreeningService(cfgFor({ cacheTtlSeconds: 60 }), { provider, log: quiet, env: {}, nowMs: () => t });
  const e = await rejects(svc.screen(WALLET));
  assert.equal(e?.code, SCREENING_UNAVAILABLE);
  fail = false;
  const r = await svc.screen(WALLET);
  assert.deepEqual(r, { decision: 'review', reasons: ['X'], providerRef: '42', screenedAt: new Date(t).toISOString(), provider: 'fake' });
  await svc.screen(WALLET);
  assert.equal(calls, 2, 'second success served from cache');
  t += 61_000;
  await svc.screen(WALLET);
  assert.equal(calls, 3, 'expired entry asks again');
});

test('concurrent screenings of one wallet share one provider call', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const provider = { name: 'fake', async screen() { calls++; await gate; return { decision: 'clear', reasons: [], providerRef: null }; } };
  const svc = createScreeningService(cfgFor(), { provider, log: quiet, env: {} });
  const both = Promise.all([svc.screen(WALLET), svc.screen(WALLET)]);
  release();
  await both;
  assert.equal(calls, 1);
});

test('fail closed: a provider timeout refuses; an adapter answer without a decision refuses', async () => {
  const hang = stubFetch((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  }));
  const cfg = cfgFor({ provider: 'chainalysis-sanctions', apiKey: 'k', baseUrl: 'https://x.test', timeoutMs: 20 });
  const svc = createScreeningService(cfg, { fetch: hang, log: quiet, env: {} });
  const e = await rejects(svc.screen(WALLET));
  assert.equal(e?.status, 503);
  assert.equal(e?.code, SCREENING_UNAVAILABLE);

  const odd = createScreeningService(cfgFor(), { provider: { name: 'odd', async screen() { return { decision: 'maybe' }; } }, log: quiet, env: {} });
  assert.equal((await rejects(odd.screen(WALLET)))?.code, SCREENING_UNAVAILABLE);
});

test('fail open applies only outside production (development switch)', async () => {
  const provider = { name: 'fake', async screen() { throw new Error('down'); } };
  const dev = createScreeningService(cfgFor({ failMode: 'open', production: false }), { provider, log: quiet, env: {} });
  assert.deepEqual((await dev.screen(WALLET)).reasons, ['PROVIDER_UNAVAILABLE_FAIL_OPEN']);
  const prod = createScreeningService(cfgFor({ failMode: 'open', production: true }), { provider, log: quiet, env: {} });
  assert.equal((await rejects(prod.screen(WALLET)))?.code, SCREENING_UNAVAILABLE);
});

test('an invalid address is a 400, not a provider call', async () => {
  const svc = createScreeningService(cfgFor(), { log: quiet, env: {} });
  assert.equal((await rejects(svc.screen('nope')))?.status, 400);
});

test('verdictOf: clear allows, blocked denies, review follows reviewAction, legacy shape works', () => {
  assert.equal(verdictOf({ decision: 'clear' }), 'allow');
  assert.equal(verdictOf({ decision: 'blocked' }), 'deny');
  assert.equal(verdictOf({ decision: 'review' }), 'deny');
  assert.equal(verdictOf({ decision: 'review' }, { reviewAction: 'allow' }), 'allow');
  assert.equal(verdictOf({ blocked: false }), 'allow');
  assert.equal(verdictOf({ blocked: true }), 'deny');
  assert.equal(verdictOf(null), 'deny');
  assert.equal(verdictOf({}), 'deny');
});

test('ttl cache drops the oldest entry past its size', () => {
  const c = createTtlCache({ ttlSeconds: 10, max: 2, now: () => 0 });
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  assert.equal(c.get('a'), undefined);
  assert.equal(c.get('c'), 3);
  assert.equal(c.size, 2);
});

// ── vendor adapters (stubbed fetch; request shapes to be confirmed with each vendor) ──

const common = { apiKey: 'key-1', baseUrl: 'https://vendor.test/', timeoutMs: 1000, chain: 'arbitrum' };

test('chainalysis sanctions: request shape; empty identifications clear, any identification blocks', async () => {
  const f = stubFetch((url) => ({ body: { identifications: url.includes('dead') ? [{ category: 'sanctions', name: 'X' }] : [] } }));
  const p = createChainalysisSanctionsProvider(common, { fetch: f });
  assert.equal((await p.screen(WALLET)).decision, 'clear');
  assert.equal(f.calls[0].url, `https://vendor.test/api/v1/address/${WALLET}`);
  assert.equal(f.calls[0].init.method, 'GET');
  assert.equal(f.calls[0].init.headers['X-API-Key'], 'key-1');
  const hit = await p.screen(DENYLISTED.toLowerCase());
  assert.equal(hit.decision, 'blocked');
  assert.deepEqual(hit.reasons, ['CHAINALYSIS_SANCTIONS']);
});

test('chainalysis sanctions: a non-2xx or a body without identifications throws (fail closed upstream)', async () => {
  const p500 = createChainalysisSanctionsProvider(common, { fetch: stubFetch(() => ({ status: 500, body: {} })) });
  assert.match((await rejects(p500.screen(WALLET)))?.message || '', /HTTP 500/);
  const odd = createChainalysisSanctionsProvider(common, { fetch: stubFetch(() => ({ body: { foo: 1 } })) });
  assert.match((await rejects(odd.screen(WALLET)))?.message || '', /unexpected answer/);
  const notJson = createChainalysisSanctionsProvider(common, { fetch: stubFetch(() => ({ body: '<html>' })) });
  assert.match((await rejects(notJson.screen(WALLET)))?.message || '', /not JSON/);
});

test('chainalysis risk: registers then reads; Severe blocks, High reviews, sanctions identification blocks', async () => {
  const answer = { risk: 'High', status: 'COMPLETE', addressIdentifications: [] };
  const f = stubFetch((url, init) => (init.method === 'POST' ? { status: 201, body: { address: WALLET } } : { body: answer }));
  const p = createChainalysisRiskProvider(common, { fetch: f });
  assert.equal((await p.screen(WALLET)).decision, 'review');
  assert.equal(f.calls[0].url, 'https://vendor.test/api/risk/v2/entities');
  assert.equal(f.calls[0].init.headers.Token, 'key-1');
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { address: WALLET });
  assert.equal(f.calls[1].url, `https://vendor.test/api/risk/v2/entities/${WALLET}`);
  answer.risk = 'Severe';
  assert.equal((await p.screen(WALLET)).decision, 'blocked');
  answer.risk = 'Low';
  assert.equal((await p.screen(WALLET)).decision, 'clear');
  answer.addressIdentifications = [{ category: 'Sanctions' }];
  assert.equal((await p.screen(WALLET)).decision, 'blocked');
  answer.status = 'IN_PROGRESS';
  assert.ok(await rejects(p.screen(WALLET)), 'an unfinished assessment is not an answer');
  answer.status = 'COMPLETE';
  answer.risk = 'Weird';
  assert.ok(await rejects(p.screen(WALLET)), 'an unknown rating is not an answer');
});

test('trm: request shape and mapping', async () => {
  let row = { addressRiskIndicators: [], entities: [], externalId: 'ref-1' };
  const f = stubFetch(() => ({ body: [row] }));
  const p = createTrmProvider(common, { fetch: f, newRef: () => 'ref-1' });
  const clear = await p.screen(WALLET);
  assert.deepEqual(clear, { decision: 'clear', reasons: [], providerRef: 'ref-1' });
  const call = f.calls[0];
  assert.equal(call.url, 'https://vendor.test/public/v2/screening/addresses');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, `Basic ${Buffer.from('key-1:key-1').toString('base64')}`);
  assert.deepEqual(JSON.parse(call.init.body), [{ address: WALLET, chain: 'arbitrum', accountExternalId: 'ref-1' }]);

  row = { addressRiskIndicators: [{ category: 'Sanctions', categoryRiskScoreLevelLabel: 'Severe', riskType: 'OWNERSHIP' }], entities: [] };
  assert.equal((await p.screen(WALLET)).decision, 'blocked');
  row = { addressRiskIndicators: [{ category: 'Mixer', categoryRiskScoreLevelLabel: 'High', riskType: 'OWNERSHIP' }], entities: [] };
  assert.equal((await p.screen(WALLET)).decision, 'review');
  row = { addressRiskIndicators: [{ category: 'Scam', categoryRiskScoreLevelLabel: 'Severe', riskType: 'COUNTERPARTY' }], entities: [] };
  assert.equal((await p.screen(WALLET)).decision, 'review');
  row = { addressRiskIndicators: [], entities: [{ category: 'Exchange', riskScoreLevelLabel: 'Low' }] };
  assert.equal((await p.screen(WALLET)).decision, 'clear');
  row = { addressRiskIndicators: [], entities: [{ category: 'Sanctioned Entity', riskScoreLevelLabel: 'Severe' }] };
  assert.equal((await p.screen(WALLET)).decision, 'blocked');
  row = { foo: 1 };
  assert.ok(await rejects(p.screen(WALLET)));
});

test('elliptic: signed request and score mapping', async () => {
  const secret = Buffer.from('elliptic-secret').toString('base64');
  let answer = { id: 'e-1', risk_score: null, error: null };
  const f = stubFetch(() => ({ body: answer }));
  const p = createEllipticProvider({ ...common, apiSecret: secret, ellipticReviewScore: 5, ellipticBlockScore: 8 },
    { fetch: f, newRef: () => 'ref-2', nowMs: () => 1700000000000 });
  assert.deepEqual(await p.screen(WALLET), { decision: 'clear', reasons: ['ELLIPTIC_NO_EXPOSURE'], providerRef: 'e-1' });
  const call = f.calls[0];
  assert.equal(call.url, 'https://vendor.test/v2/wallet/synchronous');
  const body = JSON.parse(call.init.body);
  assert.deepEqual(body, { subject: { asset: 'holistic', blockchain: 'holistic', type: 'address', hash: WALLET }, type: 'wallet_exposure', customer_reference: 'ref-2' });
  assert.equal(call.init.headers['x-access-key'], 'key-1');
  assert.equal(call.init.headers['x-access-timestamp'], '1700000000000');
  assert.equal(call.init.headers['x-access-sign'], ellipticSignature(secret, '1700000000000', 'POST', '/v2/wallet/synchronous', call.init.body));
  answer = { id: 'e-2', risk_score: 6, error: null };
  assert.equal((await p.screen(WALLET)).decision, 'review');
  answer = { id: 'e-3', risk_score: 9.5, error: null };
  assert.equal((await p.screen(WALLET)).decision, 'blocked');
  answer = { id: 'e-4', risk_score: 1, error: null };
  assert.equal((await p.screen(WALLET)).decision, 'clear');
  answer = { id: 'e-5', error: { message: 'x' } };
  assert.ok(await rejects(p.screen(WALLET)));
  answer = { id: 'e-6', error: null };
  assert.ok(await rejects(p.screen(WALLET)), 'a missing risk_score is not an answer');
});

test('trm: a TRON address is screened on the tron chain', async () => {
  const f = stubFetch(() => ({ body: [{ addressRiskIndicators: [], entities: [] }] }));
  const p = createTrmProvider(common, { fetch: f, newRef: () => 'ref-t' });
  await p.screen(TRON, { kind: 'tron' });
  assert.deepEqual(JSON.parse(f.calls[0].init.body), [{ address: TRON, chain: 'tron', accountExternalId: 'ref-t' }]);
});

// ── addresses ───────────────────────────────────────────────────────────────

const TRON = 'TScreeningTestAddress1111111111111';

test('addresses: EVM lower-cased, TRON kept as written, anything else a 400', () => {
  assert.deepEqual(normaliseAddress(DENYLISTED), { kind: 'evm', address: DENYLISTED.toLowerCase() });
  assert.deepEqual(normaliseAddress(TRON), { kind: 'tron', address: TRON });
  for (const bad of ['', 'nope', '0x1234', 'T0000000000000000000000000000000000', null]) {
    assert.equal(rejectsSync(() => normaliseAddress(bad))?.status, 400, String(bad));
  }
});

function rejectsSync(fn) { try { fn(); return null; } catch (e) { return e; } }

// ── Chainalysis Sanctions Oracle (mocked JSON-RPC; never a real network call) ──

const ORACLE = SANCTIONS_ORACLE_ADDRESSES[42161];
/** A JSON-RPC stub: `answer(params)` → the `result` word, or `{ error }` / `{ raw }`. */
function rpcStub(answer) {
  return stubFetch((url, init) => {
    const req = JSON.parse(init.body);
    const out = answer(req);
    if (out?.raw !== undefined) return { body: out.raw };
    if (out?.error) return { body: { jsonrpc: '2.0', id: req.id, error: out.error } };
    return { body: { jsonrpc: '2.0', id: req.id, result: out } };
  });
}
const word = (n) => '0x' + n.toString(16).padStart(64, '0');
const oracleCfg = { oracleChainId: 42161, rpcUrl: 'https://rpc.example.test/arb', timeoutMs: 1000 };

test('oracle: the address table is data; Arbitrum One has the published oracle', () => {
  assert.equal(ORACLE, '0x40C57923924B5c5c5455c48D93317139ADDaC8fb');
  assert.equal(SANCTIONS_ORACLE_ADDRESSES[421614], undefined, 'not deployed on Arbitrum Sepolia');
  assert.equal(IS_SANCTIONED_SELECTOR, '0xdf592f7d');
  assert.equal(isSanctionedCallData(WALLET), '0xdf592f7d' + '0'.repeat(24) + 'a1'.repeat(20));
});

test('oracle: eth_call isSanctioned on the chain\'s oracle; true blocks, false clears', async () => {
  const sanctioned = DENYLISTED.toLowerCase();
  const f = rpcStub((req) => (req.params[0].data.endsWith(sanctioned.slice(2)) ? word(1) : word(0)));
  const p = createChainalysisOracleProvider(oracleCfg, { fetch: f });
  assert.deepEqual(await p.screen(WALLET), { decision: 'clear', reasons: [], providerRef: null });
  const call = JSON.parse(f.calls[0].init.body);
  assert.equal(f.calls[0].url, oracleCfg.rpcUrl);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(call.method, 'eth_call');
  assert.deepEqual(call.params, [{ to: ORACLE, data: isSanctionedCallData(WALLET) }, 'latest']);
  assert.deepEqual(await p.screen(sanctioned), { decision: 'blocked', reasons: ['CHAINALYSIS_ORACLE_SANCTIONED'], providerRef: null });
});

test('oracle: an RPC error, no contract, a non-boolean or a TRON address are errors (fail closed upstream)', async () => {
  const cases = [
    [{ error: { code: -32000, message: 'execution reverted' } }, /RPC error/],
    [{ raw: { jsonrpc: '2.0', id: 1, result: '0x' } }, /no contract answers/],
    ['0x01', /32-byte word/],
    [word(2), /not a boolean/],
  ];
  for (const [answer, re] of cases) {
    const p = createChainalysisOracleProvider(oracleCfg, { fetch: rpcStub(() => answer) });
    assert.match((await rejects(p.screen(WALLET)))?.message || '', re);
  }
  const p500 = createChainalysisOracleProvider(oracleCfg, { fetch: stubFetch(() => ({ status: 502, body: '' })) });
  assert.match((await rejects(p500.screen(WALLET)))?.message || '', /HTTP 502/);
  const tron = createChainalysisOracleProvider(oracleCfg, { fetch: () => { throw new Error('no call expected'); } });
  assert.match((await rejects(tron.screen(TRON, { kind: 'tron' })))?.message || '', /EVM addresses only/);
});

test('oracle through the service: results cached, an outage is 503 SCREENING_UNAVAILABLE, a TRON address SCREENING_UNSUPPORTED_CHAIN', async () => {
  let down = false;
  const f = rpcStub(() => (down ? { error: { code: -32603, message: 'down' } } : word(0)));
  const cfg = load({ provider: 'chainalysis-oracle', rpcUrl: oracleCfg.rpcUrl });
  assert.equal(cfg.misconfigured, null);
  const svc = createScreeningService(cfg, { fetch: f, log: quiet, env: {} });
  assert.equal((await svc.screen(WALLET)).provider, 'chainalysis-oracle');
  down = true;
  assert.equal((await svc.screen(WALLET)).decision, 'clear', 'served from the cache');
  assert.equal(f.calls.length, 1);
  assert.equal((await rejects(svc.screen('0x' + 'b2'.repeat(20))))?.code, SCREENING_UNAVAILABLE);
  const calls = f.calls.length;
  const unsupported = await rejects(svc.screen(TRON));
  assert.equal(unsupported?.code, SCREENING_UNSUPPORTED_CHAIN);
  assert.equal(unsupported?.status, 503, 'a caller that does not know the code fails closed');
  assert.equal(unsupported?.kind, 'tron');
  assert.equal(f.calls.length, calls, 'the oracle is not asked about a TRON address');
  assert.equal(svc.supports('tron'), false);
  assert.equal(svc.supports('evm'), true);
});

// ── chain capability ────────────────────────────────────────────────────────

test('capability: every provider declares its address kinds; the oracle is EVM-only, the keyed vendors screen TRON', () => {
  assert.deepEqual(Object.keys(PROVIDER_ADDRESS_KINDS).sort(), [...PROVIDERS].sort(), 'no provider without a declaration');
  assert.equal(providerSupports('chainalysis-oracle', 'tron'), false);
  assert.equal(providerSupports('chainalysis-oracle', 'evm'), true);
  for (const p of ['chainalysis-sanctions', 'chainalysis-risk', 'trm', 'elliptic', 'mock']) assert.equal(providerSupports(p, 'tron'), true, p);
  assert.equal(providerSupports('nobody', 'evm'), false);
});

test('capability: an unsupported kind is refused before the vendor even when the layer is misconfigured; `none` asks nobody', async () => {
  // The oracle without an RPC URL in production: misconfigured, but a TRON address is a chain question.
  const cfg = load({ provider: 'chainalysis-oracle' }, { NODE_ENV: 'production' });
  assert.ok(cfg.misconfigured);
  const svc = createScreeningService(cfg, { log: quiet, env: {} });
  assert.equal((await rejects(svc.screen(TRON)))?.code, SCREENING_UNSUPPORTED_CHAIN);
  assert.equal((await rejects(svc.screen(WALLET)))?.code, SCREENING_UNAVAILABLE);
  const off = createScreeningService(loadScreeningConfig({ settings: {}, env: {}, optional: true }), { log: quiet, env: {} });
  assert.equal((await off.screen(TRON)).decision, 'clear');
  assert.equal(off.supports('tron'), true);
  // An injected adapter may declare its own kinds.
  const evmOnly = createScreeningService(load({ provider: 'mock' }), {
    log: quiet, env: {}, provider: { name: 'stub', addressKinds: ['evm'], screen: async () => ({ decision: 'clear' }) },
  });
  assert.equal((await rejects(evmOnly.screen(TRON)))?.code, SCREENING_UNSUPPORTED_CHAIN);
});

test('capability of a layer for TRON: provider, configuration and the platform layer switched off', () => {
  const prod = { NODE_ENV: 'production', SCREENING_ORACLE_RPC_URLS: '42161=https://rpc.test' };
  assert.equal(layerTronCapability({}, { optional: false, env: prod }).capable, false, 'the production default (oracle) is EVM-only');
  assert.match(layerTronCapability({}, { optional: false, env: prod }).reason, /cannot screen TRON/);
  assert.equal(layerTronCapability({ provider: 'trm', apiKey: 'k' }, { optional: false, env: prod }).capable, true);
  const noKey = layerTronCapability({ provider: 'trm' }, { optional: false, env: prod });
  assert.equal(noKey.capable, false, 'a TRON vendor without its key is not configured');
  assert.match(noKey.reason, /API key/);
  assert.deepEqual(layerTronCapability({}, { optional: true, env: prod }), { provider: 'none', enabled: false, capable: true, reason: null });
  assert.equal(layerTronCapability({ provider: 'chainalysis-oracle' }, { optional: true, env: prod }).capable, false);
});

test('a provider that cannot be built (oracle on an unknown chain, injected config) refuses all screening', async () => {
  const errors = [];
  const svc = createScreeningService({ ...load(), provider: 'chainalysis-oracle', oracleChainId: 421614, rpcUrl: 'https://r.test' },
    { log: { ...quiet, error: (m) => errors.push(m) }, env: {} });
  assert.ok(svc.misconfigured);
  assert.equal((await rejects(svc.screen(WALLET)))?.code, SCREENING_UNAVAILABLE);
  assert.ok(errors.some((m) => /REFUSING ALL SCREENING/.test(m)));
});

// ── policy rule ─────────────────────────────────────────────────────────────

test('policy: walletScreening.mode merges strictest-wins; no level says anything → null (off)', () => {
  assert.equal(normalizeRules({}).walletScreening.mode, null);
  assert.equal(normalizeRules({ walletScreening: { mode: 'sometimes' } }).walletScreening.mode, null);
  assert.equal(mergeRules([{}, {}]).walletScreening.mode, null);
  assert.equal(mergeRules([{ walletScreening: { mode: 'report' } }, {}]).walletScreening.mode, 'report');
  assert.equal(mergeRules([{ walletScreening: { mode: 'report' } }, { walletScreening: { mode: 'enforce' } }]).walletScreening.mode, 'enforce');
  assert.equal(mergeRules([{ walletScreening: { mode: 'enforce' } }, { walletScreening: { mode: 'off' } }]).walletScreening.mode, 'enforce',
    'a lower level cannot loosen');
});

test('policy: walletScreening.tron defaults to monitor; stated enforce wins, then a legacy enforce (mode enforce, no tron)', () => {
  assert.deepEqual(normalizeRules({}).walletScreening, { mode: null, tron: null });
  assert.equal(normalizeRules({ walletScreening: { tron: 'maybe' } }).walletScreening.tron, null);
  const ws = (levels) => { const w = mergeRules(levels).walletScreening; return `${w.tron}/${w.tronSource}`; };
  assert.equal(ws([{}, {}]), 'monitor/default');
  assert.equal(ws([{ walletScreening: { mode: 'report' } }]), 'monitor/default', 'report says nothing about TRON');
  assert.equal(ws([{ walletScreening: { mode: 'enforce' } }]), 'enforce/legacy', 'stored before the rule existed: unchanged');
  assert.equal(ws([{ walletScreening: { mode: 'enforce', tron: 'monitor' } }]), 'monitor/policy');
  assert.equal(ws([{ walletScreening: { mode: 'enforce' } }, { walletScreening: { mode: 'enforce', tron: 'monitor' } }]), 'enforce/legacy',
    'a lower level cannot loosen a legacy enforce');
  assert.equal(ws([{ walletScreening: { mode: 'enforce' } }, { walletScreening: { tron: 'enforce' } }]), 'enforce/policy');
});
