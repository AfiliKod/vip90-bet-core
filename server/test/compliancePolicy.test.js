/**
 * T2.3 — three-level compliance policy resolver (ADR D6, acceptance row N2).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import express from 'express';
import {
  mergeRules, normalizeRules, evaluatePolicy, REASONS, meetsMinimumAge,
} from '../src/compliance/rules.js';
import { loadPlatformDefault, loadJurisdictionPolicies } from '../src/compliance/data.js';
import { isAdultDateOfBirth } from '../src/middleware/ageGate.js';

process.env.JWT_SECRET ||= 'compliance-test-player-secret';
process.env.JWT_STAFF_SECRET ||= 'compliance-test-staff-secret';
process.env.TENANCY_MODE = 'multi';

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_compliance_t23';
const HERE = dirname(fileURLToPath(import.meta.url));

const policyOf = (...levels) => ({
  rules: mergeRules(levels),
  policyVersions: { platform: 1, jurisdiction: [], operator: null },
});

describe('merge: strictest hard stop wins', () => {
  const platform = { minimumAge: 18, kycRequiredFor: ['withdraw'], blockedCountries: ['aa'] };
  const jurisdiction = {
    minimumAge: 21, kycRequiredFor: ['deposit'], blockedCountries: ['BB'],
    allowedCurrencies: ['USD', 'EUR'], depositLimits: { daily: 500 }, selfExclusionRequired: true,
    blockedProducts: ['sports'],
  };

  test('union, max, min, intersection and OR per rule', () => {
    const r = mergeRules([platform, jurisdiction, { blockedProducts: ['poker'], depositLimits: { weekly: 2000 } }]);
    assert.deepEqual(r.blockedCountries, ['AA', 'BB']);
    assert.equal(r.minimumAge, 21);
    assert.deepEqual(r.kycRequiredFor, ['deposit', 'withdraw']);
    assert.deepEqual(r.allowedCurrencies, ['EUR', 'USD']);
    assert.deepEqual(r.blockedProducts, ['poker', 'sports']);
    assert.deepEqual(r.depositLimits, { daily: 500, weekly: 2000, monthly: null });
    assert.equal(r.selfExclusionRequired, true);
  });

  test('order of levels does not matter', () => {
    const a = mergeRules([platform, jurisdiction, { minimumAge: 19, allowedCurrencies: ['USD'] }]);
    const b = mergeRules([{ minimumAge: 19, allowedCurrencies: ['USD'] }, jurisdiction, platform]);
    assert.deepEqual(a, b);
  });

  test('operator cannot loosen any rule', () => {
    const loosening = {
      minimumAge: 16,
      kycRequiredFor: [],
      blockedCountries: [],
      allowedCurrencies: ['USD', 'EUR', 'TRY', 'GBP'],
      depositLimits: { daily: 1_000_000 },
      selfExclusionRequired: false,
      blockedProducts: [],
    };
    const without = mergeRules([platform, jurisdiction]);
    const withOperator = mergeRules([platform, jurisdiction, loosening]);
    assert.deepEqual(withOperator, without);
  });

  test('operator can tighten', () => {
    const r = mergeRules([platform, jurisdiction, { minimumAge: 25, allowedCurrencies: ['USD'], depositLimits: { daily: 100 } }]);
    assert.equal(r.minimumAge, 25);
    assert.deepEqual(r.allowedCurrencies, ['USD']);
    assert.equal(r.depositLimits.daily, 100);
  });

  test('disjoint currency lists leave nothing allowed', () => {
    const r = mergeRules([{ allowedCurrencies: ['USD'] }, { allowedCurrencies: ['EUR'] }]);
    assert.deepEqual(r.allowedCurrencies, []);
    const d = evaluatePolicy(policyOf({ allowedCurrencies: ['USD'] }, { allowedCurrencies: ['EUR'] }), 'deposit', { currency: 'usd' });
    assert.equal(d.allowed, false);
    assert.equal(d.reasons[0].code, REASONS.CURRENCY_NOT_ALLOWED);
  });

  test('evaluate: every hard stop produces a reason code', () => {
    const p = policyOf(platform, jurisdiction);
    const now = new Date('2026-11-29T12:00:00Z');
    const d = evaluatePolicy(p, 'deposit', {
      country: 'bb', dateOfBirth: '2006-01-01', kyc: 'missing', currency: 'TRY',
      product: 'sports', amount: 300, depositTotals: { daily: 250 },
    }, { now });
    assert.equal(d.allowed, false);
    assert.deepEqual(d.reasons.map((r) => r.code).sort(), [
      REASONS.AGE_BELOW_MINIMUM, REASONS.COUNTRY_BLOCKED, REASONS.CURRENCY_NOT_ALLOWED,
      REASONS.DEPOSIT_LIMIT_EXCEEDED, REASONS.KYC_REQUIRED, REASONS.PRODUCT_BLOCKED,
    ].sort());
    const ok = evaluatePolicy(p, 'deposit', {
      country: 'CC', dateOfBirth: '1990-01-01', kyc: 'approved', currency: 'EUR', amount: 100, depositTotals: { daily: 0 },
    }, { now });
    assert.equal(ok.allowed, true);
  });

  test('KYC: unknown state fails closed; not_enforced passes', () => {
    const p = policyOf(platform);
    assert.equal(evaluatePolicy(p, 'withdraw', {}).allowed, false);
    assert.equal(evaluatePolicy(p, 'withdraw', { kyc: 'not_enforced' }).allowed, true);
    assert.equal(evaluatePolicy(p, 'deposit', {}).allowed, true);
  });
});

describe('platform default policy reproduces pre-resolver behaviour', () => {
  const rules = normalizeRules(loadPlatformDefault().rules);

  test('18+, KYC before withdrawal only, nothing else', () => {
    assert.equal(rules.minimumAge, 18);
    assert.deepEqual(rules.kycRequiredFor, ['withdraw']);
    assert.deepEqual(rules.blockedCountries, []);
    assert.equal(rules.allowedCurrencies, null);
    assert.deepEqual(rules.blockedProducts, []);
    assert.deepEqual(rules.depositLimits, { daily: null, weekly: null, monthly: null });
    const p = { rules: mergeRules([rules]), policyVersions: { platform: 0, jurisdiction: [], operator: null } };
    assert.equal(evaluatePolicy(p, 'deposit', { amount: 50_000, currency: 'XYZ', country: 'ZZ' }).allowed, true);
    assert.equal(evaluatePolicy(p, 'play', {}).allowed, true);
    assert.equal(evaluatePolicy(p, 'withdraw', { kyc: 'missing' }).allowed, false);
  });

  test('isAdultDateOfBirth keeps the 18-year boundary', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    assert.equal(isAdultDateOfBirth('2008-11-29', now), true);
    assert.equal(isAdultDateOfBirth('2008-11-30', now), false);
    assert.equal(isAdultDateOfBirth(null, now), null);
    assert.equal(isAdultDateOfBirth('not-a-date', now), null);
    assert.equal(meetsMinimumAge('2005-11-30', 21, now), false);
  });

  test('no country or licence rule is hardcoded in compliance code (D6)', () => {
    const dir = join(HERE, '../src/compliance');
    const codes = loadJurisdictionPolicies().map((p) => p.jurisdiction.code);
    assert.ok(codes.includes('CW'), 'Curaçao ships as data');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const src = readFileSync(join(dir, file), 'utf8');
      assert.doesNotMatch(src, /cura[cç]ao/i, `${file} names a jurisdiction`);
      for (const code of codes) assert.doesNotMatch(src, new RegExp(`['"]${code}['"]`), `${file} hardcodes ${code}`);
    }
  });
});

describe('resolver, versioning, decision log, seed, API (database)', () => {
  let svc; let Tenant; let Jurisdiction; let CompliancePolicy; let ComplianceDecision; let runWithTenant;
  let t1; let t2; let cw;

  test.before(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(TEST_MONGO_URI);
    await mongoose.connection.dropDatabase();
    svc = await import('../src/compliance/service.js');
    ({ default: Tenant } = await import('../src/models/Tenant.js'));
    ({ default: Jurisdiction } = await import('../src/models/Jurisdiction.js'));
    ({ default: CompliancePolicy } = await import('../src/models/CompliancePolicy.js'));
    ({ default: ComplianceDecision } = await import('../src/models/ComplianceDecision.js'));
    ({ runWithTenant } = await import('../src/tenancy/context.js'));
    await Promise.all([CompliancePolicy.init(), ComplianceDecision.init(), Jurisdiction.init(), Tenant.init()]);
    t1 = await Tenant.create({ key: 'comp-t1', name: 'T1', status: 'active' });
    t2 = await Tenant.create({ key: 'comp-t2', name: 'T2', status: 'active' });
  });

  test.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('no stored policy: shipped default applies as version 0', async () => {
    const p = await svc.resolvePolicy({ tenantId: t1._id, useCache: false });
    assert.equal(p.policyVersions.platform, 0);
    assert.equal(p.levels.platform.source, 'default');
    assert.equal(p.rules.minimumAge, 18);
    assert.deepEqual(p.rules.kycRequiredFor, ['withdraw']);
  });

  test('Curaçao seed is data, idempotent', async () => {
    const first = await svc.seedCompliancePolicies();
    assert.equal(first.platform, 'created');
    assert.deepEqual(first.jurisdictions.map((j) => [j.code, j.catalogue, j.policy]), [['CW', 'created', 'created']]);
    const second = await svc.seedCompliancePolicies();
    assert.equal(second.platform, 'present');
    assert.deepEqual(second.jurisdictions.map((j) => [j.code, j.catalogue, j.policy]), [['CW', 'present', 'present']]);
    assert.equal(await Jurisdiction.countDocuments({ code: 'CW' }), 1);
    cw = await Jurisdiction.findOne({ code: 'CW' }).lean();
    assert.equal(await CompliancePolicy.countDocuments({ scopeKey: svc.jurisdictionScopeKey(cw._id) }), 1);
    assert.equal(await CompliancePolicy.countDocuments({ scopeKey: 'platform' }), 1);
  });

  test('migration 0011: deferred in single mode, seeds in multi mode, rerun safe', async () => {
    const { default: migration } = await import('../migrations/0011_compliance_policies.js');
    process.env.TENANCY_MODE = 'single';
    try {
      assert.deepEqual(await migration.up(), { deferred: true });
    } finally {
      process.env.TENANCY_MODE = 'multi';
    }
    const result = await migration.up();
    assert.equal(result.seeded.platform, 'present');
    assert.equal(await Jurisdiction.countDocuments({ code: 'CW' }), 1);
    const indexes = (await ComplianceDecision.collection.listIndexes().toArray()).map((i) => i.name);
    for (const name of ['tenant_createdAt', 'tenant_subjectId_createdAt', 'tenant_action_allowed_createdAt']) {
      assert.ok(indexes.includes(name), `${name} built`);
    }
  });

  test('N2: operator rule applies only to its own tenant', async () => {
    await svc.setTenantJurisdictions(t1._id, [String(cw._id)]);
    await svc.setTenantJurisdictions(t2._id, [String(cw._id)]);
    await svc.writePolicy({ level: 'operator', tenantId: t1._id, rules: { blockedCountries: ['XX'], minimumAge: 21 } });

    const p1 = await svc.resolvePolicy({ tenantId: t1._id });
    const p2 = await svc.resolvePolicy({ tenantId: t2._id });
    assert.deepEqual(p1.rules.blockedCountries, ['XX']);
    assert.equal(p1.rules.minimumAge, 21);
    assert.equal(p1.policyVersions.operator, 1);
    assert.deepEqual(p2.rules.blockedCountries, []);
    assert.equal(p2.rules.minimumAge, 18);
    assert.equal(p2.policyVersions.operator, null);
    assert.equal(p2.rules.selfExclusionRequired, true, 'Curaçao data applies through the link');
    assert.deepEqual(p1.policyVersions.jurisdiction, [{ id: String(cw._id), code: 'CW', version: 1 }]);

    const d1 = await svc.evaluate('register', { country: 'xx' }, { tenantId: t1._id, source: 'test' });
    const d2 = await svc.evaluate('register', { country: 'xx' }, { tenantId: t2._id, source: 'test' });
    assert.equal(d1.allowed, false);
    assert.equal(d1.reasons[0].code, REASONS.COUNTRY_BLOCKED);
    assert.equal(d2.allowed, true);
  });

  test('N2: strictest hard stop wins across platform, jurisdiction and operator', async () => {
    await svc.writePolicy({ level: 'jurisdiction', jurisdictionId: cw._id, rules: { minimumAge: 20, kycRequiredFor: ['withdraw'], selfExclusionRequired: true } });
    await svc.writePolicy({ level: 'operator', tenantId: t2._id, rules: { minimumAge: 16, kycRequiredFor: [] } });
    const p2 = await svc.resolvePolicy({ tenantId: t2._id });
    assert.equal(p2.rules.minimumAge, 20, 'jurisdiction 20 beats platform 18 and operator 16');
    assert.deepEqual(p2.rules.kycRequiredFor, ['withdraw'], 'operator cannot drop KYC');
    assert.deepEqual(p2.policyVersions.jurisdiction, [{ id: String(cw._id), code: 'CW', version: 2 }]);
    const p1 = await svc.resolvePolicy({ tenantId: t1._id });
    assert.equal(p1.rules.minimumAge, 21, 'operator 21 beats jurisdiction 20');
  });

  test('versioning: an update bumps the version and decisions reference it', async () => {
    const before = await svc.resolvePolicy({ tenantId: t1._id });
    const v = before.policyVersions.platform;
    const doc = await svc.writePolicy({ level: 'platform', rules: { minimumAge: 18, kycRequiredFor: ['withdraw'] }, expectedVersion: v, note: 'bump' });
    assert.equal(doc.version, v + 1);
    const d = await svc.evaluate('withdraw', { userId: new mongoose.Types.ObjectId(), kyc: 'approved' }, { tenantId: t1._id });
    assert.equal(d.policyVersions.platform, v + 1);
    const row = await runWithTenant(t1._id, () => ComplianceDecision.findById(d.decisionId).lean());
    assert.equal(row.policyVersions.platform, v + 1);
    assert.equal(row.policyVersions.operator, 1);
    assert.equal(row.policyVersions.jurisdiction[0].version, 2);

    await assert.rejects(
      () => svc.writePolicy({ level: 'platform', rules: {}, expectedVersion: v }),
      (err) => err.status === 409 && err.code === 'POLICY_VERSION_CONFLICT',
    );
    const history = await svc.policyHistory('platform');
    assert.deepEqual(history.map((h) => h.version), [v + 1, v]);
    await assert.rejects(() => CompliancePolicy.updateOne({ scopeKey: 'platform' }, { $set: { note: 'x' } }), /append-only/);
  });

  test('decision log: tenant-scoped, ids only, append-only', async () => {
    const userId = new mongoose.Types.ObjectId();
    const d = await svc.evaluate('deposit', { userId, dateOfBirth: '1990-01-01', country: 'TR', amount: 10 }, { tenantId: t2._id, source: 'test.deposit' });
    const row = await runWithTenant(t2._id, () => ComplianceDecision.findById(d.decisionId).lean());
    assert.equal(String(row.tenantId), String(t2._id));
    assert.equal(String(row.subjectId), String(userId));
    assert.equal(row.source, 'test.deposit');
    assert.equal(row.allowed, true);
    for (const pii of ['dateOfBirth', 'country', 'amount', 'subject']) assert.equal(pii in row, false, `${pii} not stored`);
    const t1Rows = await svc.listDecisions(t1._id, { subjectId: String(userId) });
    assert.equal(t1Rows.length, 0, 'other tenant does not see it');
    const t2Rows = await svc.listDecisions(t2._id, { subjectId: String(userId) });
    assert.equal(t2Rows.length, 1);
    await assert.rejects(
      () => runWithTenant(t2._id, () => ComplianceDecision.updateOne({ _id: d.decisionId }, { $set: { allowed: false } })),
      /append-only/,
    );
    await assert.rejects(
      () => runWithTenant(t2._id, () => ComplianceDecision.deleteOne({ _id: d.decisionId })),
      /append-only/,
    );
  });

  test('jurisdictionId narrows the jurisdiction level and must be linked', async () => {
    const other = await Jurisdiction.create({ code: 'ZZT', name: 'Test land' });
    await assert.rejects(() => svc.resolvePolicy({ tenantId: t1._id, jurisdictionId: other._id }), (e) => e.code === 'JURISDICTION_NOT_LINKED');
    const p = await svc.resolvePolicy({ tenantId: t1._id, jurisdictionId: cw._id });
    assert.equal(p.policyVersions.jurisdiction.length, 1);
  });

  test('linked jurisdiction without a policy is reported with version null', async () => {
    const bare = await Jurisdiction.create({ code: 'ZZB', name: 'Bare' });
    const t3 = await Tenant.create({ key: 'comp-t3', name: 'T3', jurisdictionIds: [bare._id] });
    const p = await svc.resolvePolicy({ tenantId: t3._id });
    assert.deepEqual(p.policyVersions.jurisdiction, [{ id: String(bare._id), code: 'ZZB', version: null }]);
  });

  test('deposit gate: operator KYC-before-deposit rule blocks only its tenant, decision logged', async () => {
    const { enforceCompliance } = await import('../src/middleware/complianceGate.js');
    await svc.writePolicy({ level: 'operator', tenantId: t1._id, rules: { blockedCountries: ['XX'], minimumAge: 21, kycRequiredFor: ['deposit'] } });
    const kyc = {
      getUsability: async () => 'usable',
      getConfig: async (k) => ({ KYC_ENABLED: 'true', KYC_FAILURE_POLICY: 'block' })[k],
      findUser: async () => ({ kycStatus: 'pending', kycVerified: false }),
    };
    const gate = enforceCompliance('deposit', {
      source: 'test.gate', kyc, getSubject: () => ({ amount: 10 }),
      findUser: async () => ({ dateOfBirth: new Date('1990-01-01') }),
    });
    const userId = new mongoose.Types.ObjectId();
    const run = (tenantId) => new Promise((resolve) => {
      runWithTenant(tenantId, () => gate({ user: { id: String(userId) } }, {}, resolve));
    });
    const err1 = await run(t1._id);
    assert.equal(err1?.status, 403);
    assert.equal(err1.code, 'KYC_REQUIRED');
    assert.ok(err1.details.decisionId);
    assert.equal(await run(t2._id), undefined);
    const rows = await svc.listDecisions(t1._id, { subjectId: String(userId) });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].allowed, false);
    assert.equal(rows[0].policyVersions.operator, 2);
  });

  test('withdrawal KYC gate logs its decision with the policy versions', async () => {
    const { assertKycForAction } = await import('../src/middleware/kycGate.js');
    const userId = new mongoose.Types.ObjectId();
    await assert.rejects(() => runWithTenant(t2._id, () => assertKycForAction('withdraw', String(userId), {
      getUsability: async () => 'usable',
      getConfig: async (k) => ({ KYC_ENABLED: 'true' })[k],
      findUser: async () => ({ kycStatus: 'pending', kycVerified: false }),
    })), (e) => e.code === 'KYC_REQUIRED');
    const rows = await svc.listDecisions(t2._id, { subjectId: String(userId) });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, 'withdraw');
    assert.equal(rows[0].source, 'kyc.withdraw');
    assert.equal(rows[0].reasons[0].code, 'KYC_REQUIRED');
  });

  describe('API authorisation', () => {
    let StaffAccount; let Role; let RoleAssignment; let Permission; let signStaffAccess;
    let createPlatformRouter; let complianceRouter; let errorHandler;

    test.before(async () => {
      ({ default: StaffAccount } = await import('../src/models/StaffAccount.js'));
      ({ default: Role } = await import('../src/models/Role.js'));
      ({ default: RoleAssignment } = await import('../src/models/RoleAssignment.js'));
      ({ default: Permission } = await import('../src/models/Permission.js'));
      ({ signStaffAccess } = await import('../src/services/staffSession.js'));
      ({ createPlatformRouter } = await import('../src/platform/routes/index.js'));
      ({ default: complianceRouter } = await import('../src/routes/compliance.js'));
      ({ errorHandler } = await import('../src/middleware/error.js'));
      const { runPlatformBootstrap } = await import('../src/platform/bootstrap.js');
      await Promise.all([StaffAccount.init(), Role.init(), RoleAssignment.init(), Permission.init()]);
      await runPlatformBootstrap({ env: { TENANCY_MODE: 'multi', TENANCY_ENFORCEMENT: 'enforce' } });
    });

    async function platformStaff(roleName, email) {
      const staff = await StaffAccount.create({ email, username: email.split('@')[0], password: 'pwd-not-used', status: 'active' });
      const role = await Role.findOne({ name: roleName, scopeType: 'platform' });
      await RoleAssignment.create({ staffId: staff._id, roleId: role._id, scopeType: 'platform', scopeId: null });
      return { staff, token: signStaffAccess(staff, { scopeType: 'platform', scopeId: null, amr: ['pwd', 'otp'] }) };
    }

    async function tenantStaff(tenant, email) {
      const staff = await StaffAccount.create({ email, username: email.split('@')[0], password: 'pwd-not-used', status: 'active' });
      const perms = await Permission.find({ key: { $in: ['admin:settings:read', 'admin:settings:write'] } });
      const role = await Role.create({
        name: `compliance_${tenant.key}_${email.split('@')[0]}`, displayName: 'Compliance', permissions: perms.map((p) => p._id),
        scopeType: 'tenant', scopeId: tenant._id,
      });
      await RoleAssignment.create({ staffId: staff._id, roleId: role._id, scopeType: 'tenant', scopeId: tenant._id });
      return { staff, token: signStaffAccess(staff, { scopeType: 'tenant', scopeId: tenant._id, amr: ['pwd', 'otp'] }) };
    }

    async function withApp(tenant, fn) {
      const app = express();
      app.use(express.json());
      app.use('/api/platform', createPlatformRouter());
      app.use('/api/admin/compliance', (req, res, next) => { if (tenant) req.tenant = { id: tenant._id }; next(); }, complianceRouter);
      app.use(errorHandler);
      const server = app.listen(0);
      try {
        await fn(`http://127.0.0.1:${server.address().port}`);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    }

    const call = (base, token, method, path, body, headers = {}) => fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });

    test('platform policy and jurisdiction policy are platform-only', async () => {
      const { token: owner } = await platformStaff('platform_owner', 'cowner@platform.example.com');
      const { token: finance } = await platformStaff('platform_finance', 'cfin@platform.example.com');
      const { token: tenantToken } = await tenantStaff(t1, 'cadmin1@t1.example.com');
      await withApp(t1, async (base) => {
        const denied = await call(base, tenantToken, 'PUT', `/api/platform/compliance/jurisdictions/${cw._id}/policy`, { rules: { minimumAge: 30 } });
        assert.equal(denied.status, 403);
        const noPerm = await call(base, finance, 'PUT', '/api/platform/compliance/platform-policy', { rules: { minimumAge: 30 } });
        assert.equal(noPerm.status, 403);

        const bad = await call(base, owner, 'PUT', `/api/platform/compliance/jurisdictions/${cw._id}/policy`, { rules: { blockedCountries: ['TOO-LONG'] } });
        assert.equal(bad.status, 400);
        const ok = await call(base, owner, 'PUT', `/api/platform/compliance/jurisdictions/${cw._id}/policy`, { rules: { minimumAge: 19, kycRequiredFor: ['withdraw'], selfExclusionRequired: true }, expectedVersion: 2 });
        assert.equal(ok.status, 201);
        assert.equal((await ok.json()).policy.version, 3);
        const conflict = await call(base, owner, 'PUT', `/api/platform/compliance/jurisdictions/${cw._id}/policy`, { rules: {}, expectedVersion: 2 });
        assert.equal(conflict.status, 409);

        const eff = await call(base, owner, 'GET', `/api/platform/compliance/tenants/${t2._id}/policy`);
        assert.equal(eff.status, 200);
        assert.equal((await eff.json()).policyVersions.jurisdiction[0].version, 3);

        const link = await call(base, owner, 'PUT', `/api/platform/compliance/tenants/${t2._id}/jurisdictions`, { jurisdictionIds: [String(cw._id)] });
        assert.equal(link.status, 200);
      });
    });

    test('tenant admin reads the effective policy and writes only its operator level', async () => {
      const { token } = await tenantStaff(t2, 'cadmin2@t2.example.com');
      await withApp(t2, async (base) => {
        const read = await call(base, token, 'GET', '/api/admin/compliance/policy');
        assert.equal(read.status, 200);
        const view = await read.json();
        assert.equal(view.operator.current.version, 1);

        const write = await call(base, token, 'PUT', '/api/admin/compliance/policy', { rules: { minimumAge: 16, blockedProducts: ['poker'] }, expectedVersion: 1 });
        assert.equal(write.status, 201);
        const body = await write.json();
        assert.equal(body.policy.version, 2);
        assert.equal(String(body.policy.tenantId), String(t2._id));
        assert.equal(body.effective.rules.minimumAge, 19, 'operator 16 cannot loosen jurisdiction 19');
        assert.deepEqual(body.effective.rules.blockedProducts, ['poker']);

        const t1Policy = await svc.resolvePolicy({ tenantId: t1._id, useCache: false });
        assert.deepEqual(t1Policy.rules.blockedProducts, [], 't2 operator rule does not reach t1');

        const decisions = await call(base, token, 'GET', '/api/admin/compliance/decisions?limit=5');
        assert.equal(decisions.status, 200);
        const { decisions: rows } = await decisions.json();
        assert.ok(rows.length > 0);
        assert.ok(rows.every((r) => String(r.tenantId) === String(t2._id)));
      });
    });

    test('tenant admin of another tenant is refused; platform staff are read-only on the tenant route', async () => {
      const { token: t1Token } = await tenantStaff(t1, 'cadmin3@t1.example.com');
      await withApp(t2, async (base) => {
        const cross = await call(base, t1Token, 'PUT', '/api/admin/compliance/policy', { rules: { minimumAge: 30 } });
        assert.equal(cross.status, 403);
        assert.equal((await cross.json()).error.code, 'CROSS_TENANT_ACCESS');
      });
      const { token: owner } = await platformStaff('platform_owner', 'cowner2@platform.example.com');
      await withApp(null, async (base) => {
        const h = { 'X-Tenant-Id': String(t2._id) };
        const read = await call(base, owner, 'GET', '/api/admin/compliance/policy', undefined, h);
        assert.equal(read.status, 200);
        const write = await call(base, owner, 'PUT', '/api/admin/compliance/policy', { rules: { minimumAge: 30 } }, h);
        assert.equal(write.status, 403);
        assert.equal((await write.json()).error.code, 'PLATFORM_READ_ONLY');
      });
    });
  });
});
