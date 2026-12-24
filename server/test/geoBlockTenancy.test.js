/**
 * Geo-block per tenant (database): the mode and the lists come from each tenant's effective compliance
 * policy (platform → jurisdiction → operator), the country-header trust from the platform setting.
 * Tenant A enforces, tenant B only reports, both block the same country; a decision row lands in the
 * right tenant's log, and policy versions are recorded.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.JWT_SECRET ||= 'geo-test-player-secret';
process.env.JWT_STAFF_SECRET ||= 'geo-test-staff-secret';
process.env.TENANCY_MODE = 'multi';

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_geo_block';
const quiet = { info() {}, warn() {}, error() {} };

describe('geo-block per tenant (database)', () => {
  let svc; let Tenant; let ComplianceDecision; let Setting; let runWithTenant; let createGeoGuard; let trust;
  let tA; let tB;

  test.before(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(TEST_MONGO_URI);
    await mongoose.connection.dropDatabase();
    svc = await import('../src/compliance/service.js');
    ({ default: Tenant } = await import('../src/models/Tenant.js'));
    ({ default: ComplianceDecision } = await import('../src/models/ComplianceDecision.js'));
    ({ default: Setting } = await import('../src/models/Setting.js'));
    ({ runWithTenant } = await import('../src/tenancy/context.js'));
    ({ createGeoGuard } = await import('../src/compliance/geo/guard.js'));
    trust = await import('../src/compliance/geo/trust.js');
    tA = await Tenant.create({ key: 'geo-a', name: 'A', status: 'active' });
    tB = await Tenant.create({ key: 'geo-b', name: 'B', status: 'active' });
    await svc.writePolicy({ level: 'platform', rules: { minimumAge: 18, kycRequiredFor: ['withdraw'], blockedCountries: ['KP'] } });
    await svc.writePolicy({ level: 'operator', tenantId: tA._id, rules: { blockedCountries: ['IR'], geoBlock: { mode: 'enforce', blockedRegions: ['UA-43'] } } });
    await svc.writePolicy({ level: 'operator', tenantId: tB._id, rules: { blockedCountries: ['IR'], geoBlock: { mode: 'report', unknownCountry: 'allow' } } });
  });

  test.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const request = (country, userId = null) => ({
    headers: country ? { 'cf-ipcountry': country } : {},
    socket: { remoteAddress: '127.0.0.1' },
    ip: '203.0.113.9',
    user: userId ? { id: String(userId) } : null,
  });
  const runAs = (tenantId, mw, req) => new Promise((resolve) => {
    runWithTenant(tenantId, () => mw(req, {}, resolve));
  });

  test('the platform trust setting is stored at platform scope; a tenant row with the same key is ignored', async () => {
    const store = trust.createGeoTrustStore({ env: {}, ttlMs: 0 });
    assert.equal((await trust.loadGeoTrust({ trustStore: store })).trustCountryHeader, false);
    await Setting.create({ key: 'geo.trustCountryHeader', value: 'true', scope: 'tenant', tenantId: tA._id, brandId: null });
    assert.equal((await trust.loadGeoTrust({ trustStore: store })).trustCountryHeader, false, 'tenant rows never count');
    const view = await trust.writeGeoTrust({ trustCountryHeader: true, trustedProxyCidrs: '127.0.0.1,::1' }, { trustStore: store });
    assert.equal(view.trustCountryHeader, true);
    assert.equal(view.trustCountryHeaderSource, 'db');
    const loaded = await trust.loadGeoTrust({ trustStore: store });
    assert.equal(loaded.trustCountryHeader, true);
    assert.equal(loaded.trustedProxyCidrs, '127.0.0.1,::1');
    await assert.rejects(() => trust.writeGeoTrust({ trustCountryHeader: true, trustedProxyCidrs: '10.0.0.0/99' }, { trustStore: store }),
      (e) => e.code === 'GEO_CONFIG_INVALID');
    // The environment is the fallback when nothing is stored.
    const envOnly = trust.createGeoTrustStore({ env: { GEO_TRUST_CF_HEADER: 'true' }, ttlMs: 0 });
    await Setting.deleteMany({ scope: 'platform', key: /^geo\./ });
    const fromEnv = await trust.geoTrustView({ trustStore: envOnly });
    assert.equal(fromEnv.trustCountryHeader, true);
    assert.equal(fromEnv.trustCountryHeaderSource, 'env');
  });

  test('enforce at tenant A, report at tenant B, for the same country', async () => {
    const guard = createGeoGuard({ trust: async () => trust.parseGeoTrust({ trustCountryHeader: 'true' }), log: quiet });
    const user = new mongoose.Types.ObjectId();
    const errA = await runAs(tA._id, guard.middleware('deposit'), request('IR', user));
    assert.equal(errA?.status, 403);
    assert.equal(errA?.code, 'GEO_BLOCKED');
    assert.equal(await runAs(tB._id, guard.middleware('deposit'), request('IR', user)), undefined, 'report mode lets it through');
    // The platform's own blocked country applies at both, in each tenant's mode.
    assert.equal((await runAs(tA._id, guard.middleware('register'), request('KP')))?.code, 'GEO_BLOCKED');
    assert.equal(await runAs(tB._id, guard.middleware('register'), request('KP')), undefined);
    // Tenant A's region and unknown-country rules are its own; B allows an unknown country.
    assert.equal((await runAs(tA._id, guard.middleware('play'), request('UA')))?.code, 'GEO_BLOCKED');
    assert.equal((await runAs(tA._id, guard.middleware('play'), request(null)))?.code, 'GEO_BLOCKED');
    assert.equal(await runAs(tB._id, guard.middleware('play'), request('UA')), undefined);
    assert.equal(await runAs(tB._id, guard.middleware('play'), request(null)), undefined);
    // Withdrawals are never gated.
    assert.equal(await runAs(tA._id, guard.middleware('withdraw'), request('IR', user)), undefined);

    const rowsA = await runWithTenant(tA._id, () => ComplianceDecision.find({ tenantId: tA._id, source: /^geo\./ }).sort({ createdAt: 1 }).lean());
    const rowsB = await runWithTenant(tB._id, () => ComplianceDecision.find({ tenantId: tB._id, source: /^geo\./ }).sort({ createdAt: 1 }).lean());
    assert.equal(rowsA.length, 4);
    assert.ok(rowsA.every((r) => r.allowed === false));
    assert.deepEqual(rowsA.map((r) => r.reasons[0].code), ['COUNTRY_BLOCKED', 'COUNTRY_BLOCKED', 'REGION_UNKNOWN', 'COUNTRY_UNKNOWN']);
    assert.equal(String(rowsA[0].subjectId), String(user));
    assert.equal(rowsA[0].policyVersions.operator, 1);
    assert.equal(rowsA[0].policyVersions.platform, 1);
    assert.equal(rowsB.length, 2, 'report mode logs only what it would have refused');
    assert.ok(rowsB.every((r) => r.allowed === true && /\(report\)$/.test(r.reasons[0].rule)));
  });

  test('a new operator policy version changes the tenant\'s mode (no restart)', async () => {
    const guard = createGeoGuard({ trust: async () => trust.parseGeoTrust({ trustCountryHeader: 'true' }), log: quiet, logDecision: null });
    await svc.writePolicy({ level: 'operator', tenantId: tB._id, rules: { blockedCountries: ['IR'], geoBlock: { mode: 'enforce', unknownCountry: 'allow' } } });
    assert.equal((await runAs(tB._id, guard.middleware('deposit'), request('IR')))?.code, 'GEO_BLOCKED');
    assert.equal(await runAs(tB._id, guard.middleware('deposit'), request(null)), undefined);
    // An operator cannot switch off what the policy above it enforces: A stays blocked whatever A writes.
    await svc.writePolicy({ level: 'platform', rules: { minimumAge: 18, kycRequiredFor: ['withdraw'], blockedCountries: ['KP'], geoBlock: { mode: 'enforce' } } });
    await svc.writePolicy({ level: 'operator', tenantId: tA._id, rules: { geoBlock: { mode: 'off', unknownCountry: 'allow' } } });
    assert.equal((await runAs(tA._id, guard.middleware('register'), request('KP')))?.code, 'GEO_BLOCKED');
    assert.equal(await runAs(tA._id, guard.middleware('register'), request('IR')), undefined, 'A dropped its own IR rule');
  });
});
