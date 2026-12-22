/**
 * Wallet screening per operator (database):
 *
 * - each operator's provider and credentials come from its own tenant settings (CORE's encrypted settings
 *   store), never from another tenant and never from the environment in multi mode;
 * - two operators screen the same wallet independently, each through its own vendor and key, with a cache
 *   per operator, and a settings change takes effect without a restart;
 * - the production guard is judged per caller chain (testnet demo override vs mainnet);
 * - the platform's optional provider is asked before every operator's;
 * - the policy rule `walletScreening` (off / report / enforce, strictest wins) drives the custodial crypto
 *   routes: tenant A enforces, tenant B only reports; refusals and would-be refusals land in the right
 *   tenant's decision log; a provider outage answers 503 SCREENING_UNAVAILABLE in enforce and changes nothing.
 *
 * Every provider is a stub (fetch / JSON-RPC): no real network call.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.TENANCY_MODE = 'multi';
process.env.JWT_SECRET ||= 'screening-test-player-secret';
process.env.JWT_STAFF_SECRET ||= 'screening-test-staff-secret';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'b7'.repeat(32);

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/betzone_test_wallet_screening';
const TEST_MNEMONIC = 'test test test test test test test test test test test junk';
const quiet = { info() {}, warn() {}, error() {} };
const rejects = (promise) => promise.then(() => null, (e) => e);
const W = '0x' + 'ab'.repeat(20);
const W2 = '0x' + 'cd'.repeat(20);
const SANCTIONED = '0x' + 'ee'.repeat(20);
// TRON (base58) addresses for the custodial TRC20 routes; synthetic.
const T_CLEAN = 'TScreeningTestCLEAN'.padEnd(34, '1');
const T_BAD = 'TScreeningTestBAD'.padEnd(34, '1');
const ELLIPTIC_SECRET = Buffer.from('elliptic-secret-b').toString('base64');

/** A vendor fetch stub: Chainalysis sanctions API and Elliptic, answering per address. */
function vendorFetch({ down = () => false } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: init.body });
    if (down()) throw new Error('ECONNREFUSED');
    let body;
    if (String(url).includes('/api/v1/address/')) {
      const listed = [SANCTIONED.slice(2), T_BAD].some((a) => String(url).includes(a));
      body = { identifications: listed ? [{ category: 'sanctions' }] : [] };
    } else if (String(url).endsWith('/v2/wallet/synchronous')) {
      const hash = JSON.parse(init.body).subject.hash;
      body = { id: 'e-1', risk_score: hash === W || hash === T_BAD ? 9 : null, error: null };
    } else {
      return { status: 404, text: async () => '' };
    }
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  fn.calls = calls;
  return fn;
}

describe('wallet screening per operator (database)', () => {
  let svc; let Tenant; let Setting; let ComplianceDecision; let User; let Transaction; let CryptoDeposit;
  let runWithTenant; let screening; let settings; let guardMod; let cryptoRouter; let deriveDepositAddress;
  let tA; let tB; let tC; let store;
  const realFetch = globalThis.fetch;

  before(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(TEST_MONGO_URI);
    await mongoose.connection.dropDatabase();
    svc = await import('../src/compliance/service.js');
    ({ default: Tenant } = await import('../src/models/Tenant.js'));
    ({ default: Setting } = await import('../src/models/Setting.js'));
    ({ default: ComplianceDecision } = await import('../src/models/ComplianceDecision.js'));
    ({ default: User } = await import('../src/models/User.js'));
    ({ default: Transaction } = await import('../src/models/Transaction.js'));
    ({ default: CryptoDeposit } = await import('../src/models/CryptoDeposit.js'));
    ({ runWithTenant } = await import('../src/tenancy/context.js'));
    screening = await import('../src/compliance/screening/layers.js');
    settings = await import('../src/compliance/screening/settings.js');
    guardMod = await import('../src/compliance/screening/guard.js');
    ({ default: cryptoRouter } = await import('../src/routes/crypto.js'));
    ({ deriveDepositAddress } = await import('../src/services/cryptoService.js'));
    for (const m of [User, Transaction, CryptoDeposit, ComplianceDecision]) { await m.createCollection().catch(() => {}); await m.init(); }

    [tA, tB, tC] = await Tenant.create([
      { key: 'scr-a', name: 'A', status: 'active' },
      { key: 'scr-b', name: 'B', status: 'active' },
      { key: 'scr-c', name: 'C', status: 'active' },
    ]);
    store = settings.createOperatorScreeningStore({ env: {}, ttlMs: 0 });
    // A: Chainalysis sanctions API; B: Elliptic. Written as the API would (validated patch).
    const a = settings.parseScreeningSettings({ provider: 'chainalysis-sanctions', apiKey: 'key-a', baseUrl: 'https://vendor-a.test' });
    await store.update(a.patch, { tenantId: String(tA._id), brandId: null, scope: 'tenant' });
    const b = settings.parseScreeningSettings({ provider: 'elliptic', apiKey: 'key-b', apiSecret: ELLIPTIC_SECRET, baseUrl: 'https://vendor-b.test' });
    await store.update(b.patch, { tenantId: String(tB._id), brandId: null, scope: 'tenant' });
    // Policy: the platform says nothing; A enforces, B reports.
    await svc.writePolicy({ level: 'operator', tenantId: tA._id, rules: { walletScreening: { mode: 'enforce' } } });
    await svc.writePolicy({ level: 'operator', tenantId: tB._id, rules: { walletScreening: { mode: 'report' } } });
  });

  after(async () => {
    globalThis.fetch = realFetch;
    guardMod.setWalletScreeningGuardForTests();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(() => svc.invalidatePolicyCache());

  /** A guard whose layers use the stub vendor (no real network call), per tenant. */
  function stubGuard({ fetch = vendorFetch(), platformLayer = null } = {}) {
    const layers = new Map();
    const guard = guardMod.createWalletScreeningGuard({
      operatorLayer: (tenantId) => {
        const key = String(tenantId);
        if (!layers.has(key)) layers.set(key, screening.createOperatorScreening({ tenantId, store, env: { NODE_ENV: 'production' }, deps: { fetch, log: quiet } }));
        return layers.get(key);
      },
      platformLayer,
      log: quiet,
    });
    return { guard, fetch };
  }

  it('stores each operator\'s credentials encrypted in its own tenant settings; the API view is masked', async () => {
    const rows = await Setting.find({ key: /^screening\./ }).lean();
    const keyA = rows.find((r) => r.key === 'screening.apiKey' && String(r.tenantId) === String(tA._id));
    assert.ok(keyA);
    assert.equal(keyA.scope, 'tenant');
    assert.notEqual(keyA.value, 'key-a', 'encrypted at rest');
    assert.equal(rows.filter((r) => r.key === 'screening.apiKey').length, 2);
    assert.equal((await store.getAll({ tenantId: String(tA._id), brandId: null })).apiKey, 'key-a');
    assert.equal((await store.getAll({ tenantId: String(tB._id), brandId: null })).apiKey, 'key-b');
    const viewA = await store.getAdminView({ tenantId: String(tA._id), brandId: null });
    const apiKey = viewA.find((f) => f.key === 'apiKey');
    assert.equal(apiKey.value, '••••');
    assert.equal(apiKey.secret, true);
    assert.equal(viewA.find((f) => f.key === 'provider').value, 'chainalysis-sanctions');
    assert.equal(viewA.find((f) => f.key === 'rpcUrl').secret, true);
  });

  it('in multi mode an operator without settings never reads SCREENING_* from the environment', async () => {
    const vars = { SCREENING_PROVIDER: 'trm', SCREENING_API_KEY: 'env-key' };
    const envStore = settings.createOperatorScreeningStore({ env: { ...vars, TENANCY_MODE: 'multi' }, ttlMs: 0 });
    const c = await envStore.getAll({ tenantId: String(tC._id), brandId: null });
    assert.equal(c.provider, '');
    assert.equal(c.apiKey, '');
    const single = settings.createOperatorScreeningStore({ env: { ...vars, TENANCY_MODE: 'single' }, ttlMs: 0 });
    assert.equal((await single.getAll({ tenantId: String(tC._id), brandId: null })).apiKey, 'env-key');
    // In production C falls back to the Sanctions Oracle, which has no RPC URL: every screening refused.
    const layer = screening.createOperatorScreening({ tenantId: tC._id, store: envStore, env: { NODE_ENV: 'production' }, deps: { log: quiet } });
    assert.equal((await rejects(layer.screen(W)))?.code, 'SCREENING_UNAVAILABLE');
  });

  it('the Sanctions Oracle default reads through the platform RPC map (mocked JSON-RPC)', async () => {
    const calls = [];
    const rpc = async (url, init) => {
      const req = JSON.parse(init.body);
      calls.push({ url: String(url), req });
      const listed = req.params[0].data.endsWith(SANCTIONED.slice(2));
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: req.id, result: '0x' + (listed ? '1' : '0').padStart(64, '0') }) };
    };
    const env = { NODE_ENV: 'production', SCREENING_ORACLE_RPC_URLS: '42161=https://rpc.example.test/arb' };
    const layer = screening.createOperatorScreening({ tenantId: tC._id, store, env, deps: { fetch: rpc, log: quiet } });
    assert.equal((await layer.screen(W)).decision, 'clear');
    assert.equal((await layer.screen(SANCTIONED)).decision, 'blocked');
    assert.equal(calls[0].url, 'https://rpc.example.test/arb');
    assert.equal(calls[0].req.params[0].to, '0x40C57923924B5c5c5455c48D93317139ADDaC8fb');
  });

  it('two operators screen the same wallet through their own vendor and key, independently', async () => {
    const fetch = vendorFetch();
    const layerA = screening.createOperatorScreening({ tenantId: tA._id, store, env: { NODE_ENV: 'production' }, deps: { fetch, log: quiet } });
    const layerB = screening.createOperatorScreening({ tenantId: tB._id, store, env: { NODE_ENV: 'production' }, deps: { fetch, log: quiet } });
    // W: clear at A (no identification), Elliptic score 9 at B. SANCTIONED: blocked at A, clear at B.
    assert.equal((await layerA.assess(W)).allow, true);
    assert.equal((await layerB.assess(W)).allow, false);
    assert.equal((await layerA.assess(SANCTIONED)).allow, false);
    assert.equal((await layerB.assess(SANCTIONED)).allow, true);
    const toA = fetch.calls.filter((c) => c.url.startsWith('https://vendor-a.test/'));
    const toB = fetch.calls.filter((c) => c.url.startsWith('https://vendor-b.test/'));
    assert.equal(toA.length, 2);
    assert.equal(toB.length, 2);
    assert.ok(toA.every((c) => c.headers['X-API-Key'] === 'key-a' && !('x-access-key' in c.headers)));
    assert.ok(toB.every((c) => c.headers['x-access-key'] === 'key-b' && !('X-API-Key' in c.headers)));
  });

  it('a settings change takes effect without a restart; the cache is per operator', async () => {
    const fetch = vendorFetch();
    const local = settings.createOperatorScreeningStore({ env: {}, ttlMs: 0 });
    const layerA = screening.createOperatorScreening({ tenantId: tA._id, store: local, env: {}, deps: { fetch, log: quiet } });
    const layerB = screening.createOperatorScreening({ tenantId: tB._id, store: local, env: {}, deps: { fetch, log: quiet } });
    await layerA.screen(W2);
    await layerA.screen(W2);
    assert.equal(fetch.calls.length, 1, 'second screening of A served from A\'s cache');
    await layerB.screen(W2);
    assert.equal(fetch.calls.length, 2, 'B does not share A\'s cache');
    await local.update({ apiKey: 'key-a2' }, { tenantId: String(tA._id), brandId: null, scope: 'tenant' });
    await layerA.screen(W2);
    assert.equal(fetch.calls.at(-1).headers['X-API-Key'], 'key-a2');
    await local.update({ apiKey: 'key-a' }, { tenantId: String(tA._id), brandId: null, scope: 'tenant' });
  });

  it('a settings write reaches every store at once (other stores of this process, other processes), per tenant', async () => {
    const admin = await import('../src/compliance/screening/admin.js');
    const { getSharedStore } = await import('../src/scale/sharedStore.js');
    // Two stores with the default 30 s cache, like CORE's own and a product module's (its own env shim).
    const writer = settings.createOperatorScreeningStore({ env: {} });
    const reader = settings.createOperatorScreeningStore({ env: {} });
    const tid = (t) => ({ tenantId: String(t._id), brandId: null });
    assert.equal((await reader.getAll(tid(tA))).baseUrl, 'https://vendor-a.test');
    assert.equal((await reader.getAll(tid(tB))).baseUrl, 'https://vendor-b.test');
    // B changes behind every cache (another process's write, before its message arrives).
    await Setting.updateOne({ key: 'screening.baseUrl', tenantId: tB._id, scope: 'tenant' }, { $set: { value: 'https://vendor-b2.test' } });

    await admin.writeScreeningSettings(writer, { tenantId: String(tA._id), brandId: null, scope: 'tenant' },
      { body: { baseUrl: 'https://vendor-a2.test' }, staff: { id: null } }, { optional: false });
    assert.equal((await reader.getAll(tid(tA))).baseUrl, 'https://vendor-a2.test', 'the other store sees A\'s write at once');
    assert.equal((await reader.getAll(tid(tB))).baseUrl, 'https://vendor-b.test', 'B\'s cached copy is not dropped by A\'s write');

    // A message from another process (the shared store's channel) drops that tenant's copy here.
    await getSharedStore().publish(settings.SCREENING_SETTINGS_CHANNEL, JSON.stringify({ layer: 'operator', tenantId: String(tB._id) }));
    await new Promise((r) => { setImmediate(r); });
    assert.equal((await reader.getAll(tid(tB))).baseUrl, 'https://vendor-b2.test');

    // The platform layer the same way.
    const platformWriter = settings.createPlatformScreeningStore({ env: {} });
    const platformReader = settings.createPlatformScreeningStore({ env: {} });
    assert.equal((await platformReader.getAll({ tenantId: null, brandId: null })).provider, '');
    await admin.writeScreeningSettings(platformWriter, { tenantId: null, brandId: null, scope: 'platform' },
      { body: { provider: 'none' }, staff: { id: null } }, { optional: true });
    assert.equal((await platformReader.getAll({ tenantId: null, brandId: null })).provider, 'none');
    assert.throws(() => settings.notifyScreeningSettingsChanged('other'), /unknown screening layer/);

    await Setting.updateOne({ key: 'screening.baseUrl', tenantId: tB._id, scope: 'tenant' }, { $set: { value: 'https://vendor-b.test' } });
    await Setting.deleteMany({ key: /^platformScreening\./ });
    const restore = settings.parseScreeningSettings({ baseUrl: 'https://vendor-a.test' });
    await store.update(restore.patch, { tenantId: String(tA._id), brandId: null, scope: 'tenant' });
    settings.notifyScreeningSettingsChanged('operator');
    settings.notifyScreeningSettingsChanged('platform');
  });

  it('production guard per caller chain: the testnet demo override works on a testnet only, never without a chain', async () => {
    const demoEnv = { NODE_ENV: 'production', SCREENING_ALLOW_MOCK_IN_PRODUCTION: 'testnet-demo' };
    const onTestnet = screening.createOperatorScreening({ tenantId: tC._id, chainId: 421614, store, env: demoEnv, deps: { log: quiet } });
    const onMainnet = screening.createOperatorScreening({ tenantId: tC._id, chainId: 42161, store, env: demoEnv, deps: { log: quiet } });
    const noChain = screening.createOperatorScreening({ tenantId: tC._id, store, env: demoEnv, deps: { log: quiet } });
    assert.equal((await onTestnet.screen(W)).provider, 'mock');
    assert.equal((await rejects(onMainnet.screen(W)))?.code, 'SCREENING_UNAVAILABLE');
    assert.equal((await rejects(noChain.screen(W)))?.code, 'SCREENING_UNAVAILABLE');
  });

  it('policy-driven guard: A enforces, B reports; decisions land in each tenant\'s log', async () => {
    const { guard } = stubGuard();
    const userA = new mongoose.Types.ObjectId();
    const userB = new mongoose.Types.ObjectId();
    // SANCTIONED at A (Chainalysis): refused, logged.
    const e = await rejects(runWithTenant(tA._id, () => guard.assert({ address: SANCTIONED, action: 'withdraw', userId: userA })));
    assert.equal(e?.status, 403);
    assert.equal(e?.code, 'SCREENING_DENIED');
    // W at B (Elliptic 9): would refuse, reported, allowed.
    const out = await runWithTenant(tB._id, () => guard.assert({ address: W, action: 'deposit', userId: userB }));
    assert.equal(out.allow, true);
    assert.equal(out.outcome, 'screened_out');
    // C has no policy opinion: off, nobody asked.
    assert.equal((await runWithTenant(tC._id, () => guard.check({ address: SANCTIONED, action: 'withdraw' }))).outcome, 'off');

    const rowsA = await runWithTenant(tA._id, () => ComplianceDecision.find({ source: /^screening\./ }).lean());
    const rowsB = await runWithTenant(tB._id, () => ComplianceDecision.find({ source: /^screening\./ }).lean());
    assert.equal(rowsA.length, 1);
    assert.equal(rowsA[0].allowed, false);
    assert.equal(rowsA[0].action, 'withdraw');
    assert.equal(rowsA[0].reasons[0].code, 'WALLET_SCREENED_OUT');
    assert.equal(rowsA[0].reasons[0].rule, 'walletScreening.operator.chainalysis-sanctions');
    assert.equal(String(rowsA[0].subjectId), String(userA));
    assert.ok(rowsA[0].policyVersions.operator >= 1);
    assert.equal(rowsB.length, 1);
    assert.equal(rowsB[0].allowed, true);
    assert.equal(rowsB[0].reasons[0].rule, 'walletScreening.operator.elliptic (report)');
    assert.equal(await runWithTenant(tC._id, () => ComplianceDecision.countDocuments({ source: /^screening\./ })), 0);
  });

  it('the strictest level wins: a platform enforce turns B\'s report into a refusal', async () => {
    const { guard } = stubGuard();
    await svc.writePolicy({ level: 'platform', rules: { walletScreening: { mode: 'enforce' } } });
    svc.invalidatePolicyCache();
    try {
      const e = await rejects(runWithTenant(tB._id, () => guard.assert({ address: W, action: 'withdraw' })));
      assert.equal(e?.code, 'SCREENING_DENIED');
    } finally {
      await svc.writePolicy({ level: 'platform', rules: {} });
      svc.invalidatePolicyCache();
    }
  });

  it('a provider outage: 503 SCREENING_UNAVAILABLE in enforce, logged and let through in report', async () => {
    const { guard } = stubGuard({ fetch: vendorFetch({ down: () => true }) });
    const e = await rejects(runWithTenant(tA._id, () => guard.assert({ address: '0x' + '9a'.repeat(20), action: 'withdraw' })));
    assert.equal(e?.status, 503);
    assert.equal(e?.code, 'SCREENING_UNAVAILABLE');
    const out = await runWithTenant(tB._id, () => guard.assert({ address: '0x' + '9a'.repeat(20), action: 'withdraw' }));
    assert.equal(out.outcome, 'unavailable');
    assert.equal(out.allow, true);
  });

  it('the platform layer is asked first at every operator; `none` switches it off', async () => {
    const platformStore = settings.createPlatformScreeningStore({ env: {}, ttlMs: 0 });
    const p = settings.parseScreeningSettings({ provider: 'chainalysis-sanctions', apiKey: 'platform-key', baseUrl: 'https://platform-vendor.test' }, { allowNone: true });
    await platformStore.update(p.patch, { tenantId: null, brandId: null, scope: 'platform' });
    const row = await Setting.findOne({ key: 'platformScreening.apiKey' }).lean();
    assert.equal(row.scope, 'platform');
    assert.equal(row.tenantId, null);
    const fetch = vendorFetch();
    const platformLayer = screening.createPlatformScreening({ store: platformStore, env: { NODE_ENV: 'production' }, deps: { fetch, log: quiet } });
    let operatorAsked = 0;
    const guard = guardMod.createWalletScreeningGuard({
      operatorLayer: () => ({ assess: async () => { operatorAsked += 1; return { allow: true, result: { decision: 'clear', provider: 'x' } }; } }),
      platformLayer,
      log: quiet,
    });
    const e = await rejects(runWithTenant(tA._id, () => guard.assert({ address: SANCTIONED, action: 'withdraw' })));
    assert.equal(e?.code, 'SCREENING_DENIED');
    assert.equal(operatorAsked, 0, 'the operator layer is not asked after a platform refusal');
    const rows = await runWithTenant(tA._id, () => ComplianceDecision.find({ 'reasons.rule': 'walletScreening.platform.chainalysis-sanctions' }).lean());
    assert.equal(rows.length, 1);
    assert.equal((await runWithTenant(tA._id, () => guard.assert({ address: W, action: 'withdraw' }))).outcome, 'clear');
    assert.equal(operatorAsked, 1);
    assert.ok(fetch.calls.every((c) => c.headers['X-API-Key'] === 'platform-key'));
    await platformStore.update({ provider: 'none' }, { tenantId: null, brandId: null, scope: 'platform' });
    assert.equal((await runWithTenant(tA._id, () => guard.assert({ address: SANCTIONED, action: 'withdraw' }))).outcome, 'clear');
  });

  describe('custodial crypto routes', () => {
    const handlerOf = (path) => {
      const layer = cryptoRouter.stack.find((l) => l.route?.path === path && l.route.methods.post);
      return layer.route.stack.at(-1).handle;
    };
    async function call(tenantId, path, req) {
      const out = { status: 200, body: null, err: null };
      const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
      await runWithTenant(tenantId, () => handlerOf(path)(req, res, (e) => { out.err = e ?? null; }));
      return out;
    }
    let guardFetch;

    before(async () => {
      process.env.CRYPTO_SEED_PHRASE = TEST_MNEMONIC;
      const { guard, fetch } = stubGuard();
      guardFetch = fetch;
      guardMod.setWalletScreeningGuardForTests(guard);
    });
    after(() => {
      delete process.env.CRYPTO_SEED_PHRASE;
      guardMod.setWalletScreeningGuardForTests();
      globalThis.fetch = realFetch;
    });

    /** TronGrid stub: the hot wallet has USDT; incoming transfers per address. */
    function tronGrid(incoming = {}) {
      globalThis.fetch = async (url) => {
        const u = String(url);
        const m = u.match(/\/v1\/accounts\/([^/]+)\/transactions\/trc20/);
        if (m) return { ok: true, json: async () => ({ data: incoming[m[1]] || [] }) };
        return { ok: true, json: async () => ({ data: [{ trc20: [{ TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: '1000000000' }], balance: 0 }] }) };
      };
    }

    async function makeUser(tenantId, name, extra = {}) {
      return runWithTenant(tenantId, () => User.create({ username: name, email: `${name}@test.local`, password: 'Password1', balance: 100000, ...extra }));
    }

    it('withdraw-request: A refuses a screened-out destination (403) and debits nothing; B reports and goes on', async () => {
      tronGrid();
      const uA = await makeUser(tA._id, 'scrwa');
      const uB = await makeUser(tB._id, 'scrwb');
      const req = (u, address) => ({ user: { id: String(u._id) }, validated: { address, usdtAmount: 50, confirmForfeit: false } });

      const refused = await call(tA._id, '/withdraw-request', req(uA, T_BAD));
      assert.equal(refused.err?.status, 403);
      assert.equal(refused.err?.code, 'SCREENING_DENIED');
      assert.equal((await runWithTenant(tA._id, () => User.findById(uA._id).lean())).balance, 100000, 'nothing debited');
      assert.equal(await runWithTenant(tA._id, () => Transaction.countDocuments({ userId: uA._id, type: 'crypto_withdraw' })), 0);
      assert.ok(guardFetch.calls.some((c) => c.url === `https://vendor-a.test/api/v1/address/${T_BAD}`), 'TRON address sent as written');

      const cleared = await call(tA._id, '/withdraw-request', req(uA, T_CLEAN));
      assert.equal(cleared.err, null, cleared.err?.message);
      assert.equal(cleared.status, 200, JSON.stringify(cleared.body));

      const reported = await call(tB._id, '/withdraw-request', req(uB, T_BAD));
      assert.equal(reported.err, null, reported.err?.message);
      assert.equal(reported.status, 200);
      const rowsB = await runWithTenant(tB._id, () => ComplianceDecision.find({ source: 'screening.withdraw', subjectId: uB._id }).lean());
      assert.equal(rowsB.length, 1);
      assert.equal(rowsB[0].allowed, true);
    });

    it('check-deposit: A holds a deposit from a screened-out source (never credited); B credits it and reports', async () => {
      const uA = await makeUser(tA._id, 'scrda', { balance: 10, cryptoDepositIndex: 11 });
      const uB = await makeUser(tB._id, 'scrdb', { balance: 10, cryptoDepositIndex: 12 });
      const addrA = deriveDepositAddress(11);
      const addrB = deriveDepositAddress(12);
      const transfer = (to, from, txId, usdt = 5) => ({ transaction_id: txId, to, from, value: String(usdt * 1_000_000), type: 'Transfer' });
      tronGrid({
        [addrA]: [transfer(addrA, T_BAD, 'a1'.repeat(32)), transfer(addrA, T_CLEAN, 'a2'.repeat(32))],
        [addrB]: [transfer(addrB, T_BAD, 'b1'.repeat(32))],
      });

      const a = await call(tA._id, '/check-deposit', { user: { id: String(uA._id) } });
      assert.equal(a.err, null, a.err?.message);
      assert.deepEqual(a.body.screeningHeld.map((h) => h.txHash), ['a1'.repeat(32)]);
      assert.equal(a.body.credited.length, 1);
      const held = await runWithTenant(tA._id, () => CryptoDeposit.findOne({ txHash: 'a1'.repeat(32) }).lean());
      assert.equal(held.status, 'screening_held');
      assert.equal(held.creditedAt, null);
      assert.equal(held.fromAddress, T_BAD);
      // Checked again: the held deposit is not looked at twice.
      const again = await call(tA._id, '/check-deposit', { user: { id: String(uA._id) } });
      assert.equal(again.body.screeningHeld, undefined);
      assert.equal(again.body.credited.length, 0);

      const b = await call(tB._id, '/check-deposit', { user: { id: String(uB._id) } });
      assert.equal(b.err, null, b.err?.message);
      assert.equal(b.body.screeningHeld, undefined);
      assert.equal(b.body.credited.length, 1);
      const rowsB = await runWithTenant(tB._id, () => ComplianceDecision.find({ source: 'screening.deposit', subjectId: uB._id }).lean());
      assert.equal(rowsB.length, 1);
      assert.equal(rowsB[0].allowed, true);
    });

    it('check-deposit: a provider outage in enforce answers 503 and credits nothing (retried on the next check)', async () => {
      const { guard } = stubGuard({ fetch: vendorFetch({ down: () => true }) });
      guardMod.setWalletScreeningGuardForTests(guard);
      try {
        const uA = await makeUser(tA._id, 'scrdo', { balance: 10, cryptoDepositIndex: 13 });
        const addr = deriveDepositAddress(13);
        tronGrid({ [addr]: [{ transaction_id: 'c1'.repeat(32), to: addr, from: T_CLEAN, value: '5000000', type: 'Transfer' }] });
        const out = await call(tA._id, '/check-deposit', { user: { id: String(uA._id) } });
        assert.equal(out.err?.status, 503);
        assert.equal(out.err?.code, 'SCREENING_UNAVAILABLE');
        assert.equal(await runWithTenant(tA._id, () => CryptoDeposit.countDocuments({ userId: uA._id })), 0);
        assert.equal((await runWithTenant(tA._id, () => User.findById(uA._id).lean())).balance, 10);
      } finally {
        guardMod.setWalletScreeningGuardForTests(stubGuard().guard);
      }
    });
  });

  describe('TRON (TRC20) with an EVM-only provider', () => {
    const PROD = { NODE_ENV: 'production', SCREENING_ORACLE_RPC_URLS: '42161=https://rpc.example.test/arb' };
    let tD; let tE; let platformStore; let admin; let CompliancePolicy;
    const tronDeps = () => ({ operatorStore: store, platformStore, env: PROD });

    before(async () => {
      ({ default: CompliancePolicy } = await import('../src/models/CompliancePolicy.js'));
      admin = await import('../src/compliance/screening/admin.js');
      platformStore = settings.createPlatformScreeningStore({ env: {}, ttlMs: 0 });
      // D: no provider set (production default: the EVM-only Sanctions Oracle). E: TRM, which screens TRON.
      [tD, tE] = await Tenant.create([
        { key: 'scr-d', name: 'D', status: 'active' },
        { key: 'scr-e', name: 'E', status: 'active' },
      ]);
      const e = settings.parseScreeningSettings({ provider: 'trm', apiKey: 'key-e', baseUrl: 'https://vendor-e.test' });
      await store.update(e.patch, { tenantId: String(tE._id), brandId: null, scope: 'tenant' });
      process.env.CRYPTO_SEED_PHRASE = TEST_MNEMONIC;
    });
    after(() => {
      delete process.env.CRYPTO_SEED_PHRASE;
      guardMod.setWalletScreeningGuardForTests();
      globalThis.fetch = realFetch;
    });

    /** Oracle JSON-RPC (EVM) and TRM (TRON and EVM): TRM lists T_BAD. */
    function tronFetch() {
      const calls = [];
      const fn = async (url, init) => {
        calls.push({ url: String(url), body: init.body });
        if (String(url).includes('rpc.example.test')) {
          const req = JSON.parse(init.body);
          return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: req.id, result: '0x' + '0'.padStart(64, '0') }) };
        }
        const [entry] = JSON.parse(init.body);
        const bad = entry.address === T_BAD;
        return { status: 200, text: async () => JSON.stringify([{ address: entry.address, addressRiskIndicators: [], entities: [], addressSubmitted: entry.address, chain: entry.chain, accountExternalId: entry.accountExternalId, ...(bad ? { addressRiskIndicators: [{ category: 'Sanctions', riskType: 'OWNERSHIP', categoryRiskScoreLevelLabel: 'Severe' }] } : {}) }]) };
      };
      fn.calls = calls;
      return fn;
    }
    function prodGuard(fetch = tronFetch()) {
      const layers = new Map();
      return guardMod.createWalletScreeningGuard({
        operatorLayer: (tenantId) => {
          const key = String(tenantId);
          if (!layers.has(key)) layers.set(key, screening.createOperatorScreening({ tenantId, store, env: PROD, deps: { fetch, log: quiet } }));
          return layers.get(key);
        },
        platformLayer: null,
        log: quiet,
      });
    }

    it('policy writes: `mode: enforce` stores tron monitor by default; tron enforce needs a TRON-capable provider, per operator', async () => {
      const d = await svc.writePolicy({ level: 'operator', tenantId: tD._id, rules: { walletScreening: { mode: 'enforce' } }, tronDeps: tronDeps() });
      assert.deepEqual(d.rules.walletScreening, { mode: 'enforce', tron: 'monitor' });
      const refused = await rejects(svc.writePolicy({
        level: 'operator', tenantId: tD._id, rules: { walletScreening: { mode: 'enforce', tron: 'enforce' } }, tronDeps: tronDeps(),
      }));
      assert.equal(refused?.status, 409);
      assert.equal(refused?.code, 'SCREENING_TRON_VENDOR_REQUIRED');
      assert.match(refused.message, /cannot screen TRON/);
      assert.equal((await svc.latestPolicy(svc.operatorScopeKey(tD._id))).version, d.version, 'nothing written');
      // E has TRM: the same rule is accepted for E, and D's refusal says nothing about E.
      const e = await svc.writePolicy({
        level: 'operator', tenantId: tE._id, rules: { walletScreening: { mode: 'enforce', tron: 'enforce' } }, tronDeps: tronDeps(),
      });
      assert.equal(e.rules.walletScreening.tron, 'enforce');
      // The platform and jurisdiction levels cannot enforce TRON for every operator at once.
      const platform = await rejects(svc.writePolicy({ level: 'platform', rules: { walletScreening: { tron: 'enforce' } }, tronDeps: tronDeps() }));
      assert.equal(platform?.code, 'SCREENING_TRON_ENFORCE_OPERATOR_ONLY');
    });

    it('monitor: D\'s TRON deposit and withdrawal go through, SCREENING_UNSUPPORTED_CHAIN in D\'s log only; E screens TRON and refuses', async () => {
      const guard = prodGuard();
      const d = await runWithTenant(tD._id, () => guard.assert({ address: T_BAD, action: 'deposit', userId: null }));
      assert.equal(d.allow, true);
      assert.equal(d.outcome, 'unsupported_chain');
      assert.deepEqual(d.unsupported, ['operator']);
      const rowsD = await runWithTenant(tD._id, () => ComplianceDecision.find({ 'reasons.code': 'SCREENING_UNSUPPORTED_CHAIN' }).lean());
      assert.equal(rowsD.length, 1);
      assert.equal(rowsD[0].allowed, true);
      assert.equal(rowsD[0].reasons[0].rule, 'walletScreening.operator.chainalysis-oracle.tron (monitor)');
      assert.equal(String(rowsD[0].tenantId), String(tD._id));
      // E: the same address is screened by TRM and refused; nothing unsupported is logged for E.
      const e = await rejects(runWithTenant(tE._id, () => guard.assert({ address: T_BAD, action: 'withdraw' })));
      assert.equal(e?.code, 'SCREENING_DENIED');
      assert.equal(await runWithTenant(tE._id, () => ComplianceDecision.countDocuments({ 'reasons.code': 'SCREENING_UNSUPPORTED_CHAIN' })), 0);
      // EVM addresses are still screened by D's oracle.
      assert.equal((await runWithTenant(tD._id, () => guard.assert({ address: W, action: 'withdraw' }))).outcome, 'clear');
    });

    it('check-deposit on D (enforce + tron monitor, oracle only): credited, not answered 503', async () => {
      guardMod.setWalletScreeningGuardForTests(prodGuard());
      const u = await runWithTenant(tD._id, () => User.create({ username: 'scrtd', email: 'scrtd@test.local', password: 'Password1', balance: 10, cryptoDepositIndex: 21 }));
      const addr = deriveDepositAddress(21);
      globalThis.fetch = async (url) => {
        const m = String(url).match(/\/v1\/accounts\/([^/]+)\/transactions\/trc20/);
        if (m) return { ok: true, json: async () => ({ data: m[1] === addr ? [{ transaction_id: 'd1'.repeat(32), to: addr, from: T_CLEAN, value: '5000000', type: 'Transfer' }] : [] }) };
        return { ok: true, json: async () => ({ data: [] }) };
      };
      const layer = cryptoRouter.stack.find((l) => l.route?.path === '/check-deposit' && l.route.methods.post);
      const out = { status: 200, body: null, err: null };
      const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
      await runWithTenant(tD._id, () => layer.route.stack.at(-1).handle({ user: { id: String(u._id) } }, res, (e) => { out.err = e ?? null; }));
      assert.equal(out.err, null, out.err?.message);
      assert.equal(out.body.credited.length, 1);
      assert.equal(out.body.screeningHeld, undefined);
    });

    it('legacy: a stored enforce without the TRON rule keeps answering 503 and the settings view warns; re-saving keeps it', async () => {
      // As stored before walletScreening.tron existed (written directly, like an old version).
      const latest = await svc.latestPolicy(svc.operatorScopeKey(tD._id));
      await CompliancePolicy.create({
        scopeKey: svc.operatorScopeKey(tD._id), level: 'operator', tenantId: tD._id, version: latest.version + 1,
        rules: { walletScreening: { mode: 'enforce' } }, createdVia: 'tenant',
      });
      svc.invalidatePolicyCache();
      const guard = prodGuard();
      const e = await rejects(runWithTenant(tD._id, () => guard.assert({ address: T_CLEAN, action: 'withdraw' })));
      assert.equal(e?.status, 503, 'unchanged: every TRON request refused');
      assert.equal(e?.code, 'SCREENING_UNAVAILABLE');
      const view = await admin.screeningSettingsView(store, { tenantId: String(tD._id), brandId: null }, { optional: false, env: PROD });
      assert.equal(view.status.tron.capable, false);
      assert.equal(view.status.tron.rule, 'enforce');
      assert.equal(view.status.tron.source, 'legacy');
      assert.match(view.status.tron.warning, /every TRON deposit and withdrawal is refused with 503/);
      assert.ok(view.status.warnings.includes(view.status.tron.warning));
      // Re-saving for another reason (same mode, no TRON rule) does not silently switch it to monitor.
      const again = await svc.writePolicy({
        level: 'operator', tenantId: tD._id, rules: { minimumAge: 21, walletScreening: { mode: 'enforce' } }, tronDeps: tronDeps(),
      });
      assert.equal(again.rules.walletScreening.tron, null);
      svc.invalidatePolicyCache();
      assert.equal((await svc.resolvePolicy({ tenantId: tD._id, useCache: false })).rules.walletScreening.tronSource, 'legacy');
      // Stating monitor ends it.
      await svc.writePolicy({ level: 'operator', tenantId: tD._id, rules: { walletScreening: { mode: 'enforce', tron: 'monitor' } }, tronDeps: tronDeps() });
      svc.invalidatePolicyCache();
      assert.equal((await runWithTenant(tD._id, () => guard.assert({ address: T_CLEAN, action: 'withdraw' }))).outcome, 'unsupported_chain');
      const after = await admin.screeningSettingsView(store, { tenantId: String(tD._id), brandId: null }, { optional: false, env: PROD });
      assert.match(after.status.tron.warning, /recorded as SCREENING_UNSUPPORTED_CHAIN/);
    });

    it('settings API: an operator enforcing TRON cannot switch to an EVM-only provider; another TRON vendor is fine', async () => {
      const scopeE = { tenantId: String(tE._id), brandId: null, scope: 'tenant' };
      const reqOf = (body) => ({ body, staff: { id: null } });
      const refused = await rejects(admin.writeScreeningSettings(store, scopeE, reqOf({ provider: 'chainalysis-oracle' }), { optional: false, env: PROD }));
      assert.equal(refused?.status, 409);
      assert.equal(refused?.code, 'SCREENING_TRON_VENDOR_REQUIRED');
      assert.equal((await store.getAll({ tenantId: String(tE._id), brandId: null })).provider, 'trm', 'nothing stored');
      const view = await admin.writeScreeningSettings(store, scopeE,
        reqOf({ provider: 'chainalysis-sanctions', apiKey: 'key-e2', baseUrl: 'https://vendor-e.test' }), { optional: false, env: PROD });
      assert.equal(view.status.tron.capable, true);
      assert.equal(view.status.tron.warning, null);
      // The platform layer cannot become EVM-only while an operator enforces TRON either.
      const platformRefused = await rejects(admin.writeScreeningSettings(platformStore, { tenantId: null, brandId: null, scope: 'platform' },
        reqOf({ provider: 'chainalysis-oracle' }), { optional: true, env: PROD }));
      assert.equal(platformRefused?.code, 'SCREENING_TRON_VENDOR_REQUIRED');
      // D (tron monitor) may switch providers freely: nothing enforces TRON there.
      const scopeD = { tenantId: String(tD._id), brandId: null, scope: 'tenant' };
      await admin.writeScreeningSettings(store, scopeD, reqOf({ provider: 'chainalysis-oracle' }), { optional: false, env: PROD });
    });
  });
});
