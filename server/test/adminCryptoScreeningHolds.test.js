// Staff flow for crypto deposits held by wallet screening (`screening_held`), and the refusal of manual
// balance changes for a noncustodial tenant.
//
// TENANCY_MODE=multi, TENANCY_ENFORCEMENT=enforce, the REAL app over HTTP with the tenant Host header.
// T1 and T2 are custodial; NC is entitled to a fake noncustodial module. Tenant staff use StaffAccount
// tokens whose roles carry exactly the permissions each test needs.
const savedEnv = {};
for (const key of ['NODE_ENV', 'TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'ADMIN_ALLOWED_IPS', 'CLIENT_URL']) {
  savedEnv[key] = process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.CLIENT_URL = 'https://platform.holds.example.com';
process.env.JWT_SECRET ||= 'holds-player-secret';
process.env.JWT_REFRESH_SECRET ||= 'holds-refresh-secret';
process.env.JWT_STAFF_SECRET ||= 'holds-staff-secret';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'd'.repeat(64);
delete process.env.ADMIN_ALLOWED_IPS;

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { default: User } = await import('../src/models/User.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { default: Transaction } = await import('../src/models/Transaction.js');
const { default: CryptoDeposit } = await import('../src/models/CryptoDeposit.js');
const { default: BonusWagering } = await import('../src/models/BonusWagering.js');
const { default: AdminAction } = await import('../src/models/AdminAction.js');
const { default: StaffAccount } = await import('../src/models/StaffAccount.js');
const { default: Role } = await import('../src/models/Role.js');
const { default: RoleAssignment } = await import('../src/models/RoleAssignment.js');
const { default: Permission } = await import('../src/models/Permission.js');
const { runWithTenant, runAsPlatform } = await import('../src/tenancy/context.js');
const { extensions } = await import('../src/extensions/index.js');
const { createApp } = await import('../src/app.js');
const { clearDomainHostCache } = await import('../src/middleware/tenantHost.js');
const { signStaffAccess } = await import('../src/services/staffSession.js');
const { default: userUniqueMigration } = await import('../migrations/0010_tenancy_user_unique_per_tenant.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_screening_holds';

const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const NC = new mongoose.Types.ObjectId();
const HOSTS = { t1: 'one.holds.example.com', t2: 'two.holds.example.com', nc: 'nc.holds.example.com' };
const TENANTS = { t1: T1, t2: T2, nc: NC };
const mailOf = (local) => [local, 'example.invalid'].join('@');
const START_BALANCE = 1000;

extensions.register({
  key: 'holds-nc-test',
  productMode: (tenant) => (tenant?.entitlements?.modules?.includes('holds-nc-test')
    ? { mode: 'noncustodial', disabledApiPrefixes: [] } : null),
});

let server;
let port;
const players = {};
const staff = {}; // label -> { finance, reader, none }

function request(host, path, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        assert.ok(res.statusCode < 500, `${method} ${path} (Host: ${host}) answered ${res.statusCode}: ${text.slice(0, 400)}`);
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, text, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function staffToken(tenant, label, keys) {
  const permissionIds = await Promise.all(keys.map(async (key) => (
    await Permission.findOneAndUpdate({ key }, { $setOnInsert: { key, name: key, category: key.split(':')[1] } }, { upsert: true, new: true })
  )._id));
  const role = await Role.create({ name: `holds_${label}`, displayName: `Holds ${label}`, permissions: permissionIds, scopeType: 'tenant', scopeId: tenant });
  const account = await StaffAccount.create({ email: mailOf(`holds.${label}`), username: `holds_${label}`, password: 'pwd', status: 'active' });
  await RoleAssignment.create({ staffId: account._id, roleId: role._id, scopeType: 'tenant', scopeId: tenant });
  return signStaffAccess(account, { scopeType: 'tenant', scopeId: tenant, amr: ['pwd', 'otp'] });
}

const inTenant = (label, fn) => runWithTenant(TENANTS[label], fn);
const balanceOf = (label) => inTenant(label, async () => (await User.findById(players[label]._id).lean()).balance);
let seq = 0;
/** A held deposit of the tenant's player (as check-deposit records it). */
const held = (label, over = {}) => inTenant(label, () => {
  seq += 1;
  return CryptoDeposit.create({
    userId: players[label]._id,
    txHash: `${String(seq).padStart(4, '0')}${'b'.repeat(60)}`,
    fromAddress: 'T' + 'S'.repeat(33),
    toAddress: 'T' + 'D'.repeat(33),
    usdtAmount: 50,
    creditedTRY: 1500,
    status: 'screening_held',
    ...over,
  });
});
const ledgerOf = (label, txHash) => inTenant(label, () => Transaction.find({ idempotencyKey: `crypto_deposit_${txHash}` }).lean());

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await userUniqueMigration.up();
  clearDomainHostCache();
  await Tenant.create([
    { _id: T1, key: 'holds-one', name: 'Holds One', status: 'active' },
    { _id: T2, key: 'holds-two', name: 'Holds Two', status: 'active' },
    { _id: NC, key: 'holds-nc', name: 'Holds NC', status: 'active', entitlements: { modules: ['holds-nc-test'] } },
  ]);
  await Domain.create(Object.entries(HOSTS).map(([label, host]) => (
    { host, tenantId: TENANTS[label], isPrimary: true, purpose: 'player', verifiedAt: new Date() }
  )));
  await Promise.all([Transaction, CryptoDeposit].map((m) => m.init()));
  for (const label of Object.keys(TENANTS)) {
    players[label] = await inTenant(label, () => User.create({
      username: 'holds_player', email: mailOf('holds.player'), password: 'Holds#Password1', balance: START_BALANCE,
    }));
    staff[label] = {
      finance: await staffToken(TENANTS[label], `${label}_finance`, ['admin:transactions:read', 'admin:transactions:write', 'admin:users:read', 'admin:users:balance']),
      reader: await staffToken(TENANTS[label], `${label}_reader`, ['admin:transactions:read']),
      none: await staffToken(TENANTS[label], `${label}_none`, ['admin:settings:read']),
    };
  }
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = server.address().port;
});

beforeEach(async () => {
  await runAsPlatform('holds test reset', () => Promise.all([
    CryptoDeposit.deleteMany({}), Transaction.deleteMany({}), AdminAction.deleteMany({}), BonusWagering.deleteMany({}),
    User.updateMany({}, { $set: { balance: START_BALANCE } }),
  ]));
});

after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
  server?.closeAllConnections?.();
  if (server) await new Promise((resolve) => server.close(resolve));
  clearDomainHostCache();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const base = '/api/admin/crypto/screening-holds';

describe('screening holds: list, release, return', () => {
  test('list shows the tenant\'s held deposits with counts per state, and filters by state', async () => {
    const a = await held('t1');
    await held('t1', { status: 'returned', screeningReview: { decision: 'returned', reason: 'x', at: new Date() } });
    await held('t1', { status: 'pending_approval' }); // not a hold
    const res = await request(HOSTS.t1, base, { token: staff.t1.reader });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.holds.map((h) => h.id), [String(a._id)]);
    assert.equal(res.body.holds[0].username, 'holds_player');
    assert.equal(res.body.holds[0].state, 'held');
    assert.equal(res.body.holds[0].amount, 1500);
    assert.deepEqual(res.body.counts, { held: 1, released: 0, returned: 1 });
    const returned = await request(HOSTS.t1, `${base}?state=returned`, { token: staff.t1.reader });
    assert.equal(returned.body.holds.length, 1);
    assert.equal(returned.body.holds[0].review.reason, 'x');
    assert.equal((await request(HOSTS.t1, `${base}?state=bogus`, { token: staff.t1.reader })).status, 400);
  });

  test('release credits the deposit once as a normal deposit; a repeat is a no-op', async () => {
    const d = await held('t1');
    const res = await request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance, body: { note: 'false positive' } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.duplicate, false);
    assert.equal(res.body.hold.state, 'released');
    assert.equal(res.body.newBalance, START_BALANCE + 1500);
    assert.equal(await balanceOf('t1'), START_BALANCE + 1500);
    const ledger = await ledgerOf('t1', d.txHash);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].type, 'crypto_deposit');
    assert.equal(ledger[0].status, 'completed');
    assert.equal(ledger[0].amount, 1500);
    assert.equal(String(ledger[0].cryptoDepositId), String(d._id));
    const stored = await inTenant('t1', () => CryptoDeposit.findById(d._id).lean());
    assert.equal(stored.status, 'credited');
    assert.ok(stored.creditedAt);
    assert.equal(stored.screeningReview.decision, 'released');
    assert.equal(stored.screeningReview.reason, 'false positive');
    assert.equal(String(stored.screeningReview.transactionId), String(ledger[0]._id));

    const again = await request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.duplicate, true);
    assert.equal(await balanceOf('t1'), START_BALANCE + 1500);
    assert.equal((await ledgerOf('t1', d.txHash)).length, 1);

    const back = await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token: staff.t1.finance, body: { reason: 'late' } });
    assert.equal(back.status, 409);
    assert.equal(back.body.error.code, 'SCREENING_HOLD_RESOLVED');
  });

  test('concurrent releases of one deposit credit it exactly once', async () => {
    const d = await held('t1');
    const results = await Promise.all(Array.from({ length: 5 }, () => (
      request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance })
    )));
    assert.ok(results.every((r) => r.status === 200 || r.status === 409), results.map((r) => r.text).join('\n'));
    assert.equal(results.filter((r) => r.status === 200 && r.body.duplicate === false).length, 1);
    assert.equal(await balanceOf('t1'), START_BALANCE + 1500);
    assert.equal((await ledgerOf('t1', d.txHash)).length, 1);
  });

  test('a transfer already in the ledger is never credited again: release answers 409 and the hold stays', async () => {
    const d = await held('t1');
    await inTenant('t1', () => Transaction.create({
      userId: players.t1._id, type: 'crypto_deposit', amount: 1500, balanceBefore: 0, balanceAfter: 1500,
      status: 'completed', idempotencyKey: `crypto_deposit_${d.txHash}`, currency: 'TRY',
    }));
    const res = await request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.error.code, 'DUPLICATE_TRANSACTION');
    assert.equal(await balanceOf('t1'), START_BALANCE);
    assert.equal((await inTenant('t1', () => CryptoDeposit.findById(d._id).lean())).status, 'screening_held');
  });

  test('return marks the deposit returned with its reason, never credits, and is idempotent', async () => {
    const d = await held('t1');
    assert.equal((await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token: staff.t1.finance, body: {} })).status, 400);
    assert.equal((await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token: staff.t1.finance, body: { reason: '  ' } })).status, 400);
    const res = await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token: staff.t1.finance, body: { reason: 'sanctioned source' } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.duplicate, false);
    assert.equal(res.body.hold.state, 'returned');
    assert.equal(res.body.hold.review.reason, 'sanctioned source');
    const again = await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token: staff.t1.finance, body: { reason: 'other' } });
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.hold.review.reason, 'sanctioned source', 'the first reason is kept');
    assert.equal(await balanceOf('t1'), START_BALANCE);
    assert.equal((await ledgerOf('t1', d.txHash)).length, 0);
    const rel = await request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance });
    assert.equal(rel.status, 409);
    assert.equal(rel.body.error.code, 'SCREENING_HOLD_RESOLVED');
  });

  test('a deposit that was never held cannot be released or returned', async () => {
    const d = await held('t1', { status: 'pending_approval' });
    const rel = await request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance });
    assert.equal(rel.status, 409);
    assert.equal(rel.body.error.code, 'NOT_SCREENING_HELD');
    const ret = await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token: staff.t1.finance, body: { reason: 'x' } });
    assert.equal(ret.status, 409);
    assert.equal((await request(HOSTS.t1, `${base}/not-an-id/release`, { method: 'POST', token: staff.t1.finance })).status, 404);
  });

  test('permissions: listing needs admin:transactions:read, acting needs admin:transactions:write', async () => {
    const d = await held('t1');
    assert.equal((await request(HOSTS.t1, base, { token: staff.t1.none })).status, 403);
    assert.equal((await request(HOSTS.t1, base)).status, 401);
    for (const token of [staff.t1.none, staff.t1.reader]) {
      assert.equal((await request(HOSTS.t1, `${base}/${d._id}/release`, { method: 'POST', token })).status, 403);
      assert.equal((await request(HOSTS.t1, `${base}/${d._id}/return`, { method: 'POST', token, body: { reason: 'x' } })).status, 403);
    }
    assert.equal((await inTenant('t1', () => CryptoDeposit.findById(d._id).lean())).status, 'screening_held');
    assert.equal(await balanceOf('t1'), START_BALANCE);
  });

  test('tenant isolation: another tenant\'s staff neither see nor act on a hold (404)', async () => {
    const d = await held('t1');
    const list = await request(HOSTS.t2, base, { token: staff.t2.finance });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.holds, []);
    assert.deepEqual(list.body.counts, { held: 0, released: 0, returned: 0 });
    assert.equal((await request(HOSTS.t2, `${base}/${d._id}/release`, { method: 'POST', token: staff.t2.finance })).status, 404);
    assert.equal((await request(HOSTS.t2, `${base}/${d._id}/return`, { method: 'POST', token: staff.t2.finance, body: { reason: 'x' } })).status, 404);
    // A T1 token on T2's host is refused as well.
    const cross = await request(HOSTS.t2, `${base}/${d._id}/release`, { method: 'POST', token: staff.t1.finance });
    assert.ok([401, 403, 404].includes(cross.status), cross.text);
    assert.equal((await inTenant('t1', () => CryptoDeposit.findById(d._id).lean())).status, 'screening_held');
    assert.equal(await balanceOf('t1'), START_BALANCE);
  });

  test('release and return are written to the admin audit log with the outcome', async () => {
    const a = await held('t1');
    const b = await held('t1');
    await request(HOSTS.t1, `${base}/${a._id}/release`, { method: 'POST', token: staff.t1.finance, body: { note: 'ok' } });
    await request(HOSTS.t1, `${base}/${b._id}/return`, { method: 'POST', token: staff.t1.finance, body: { reason: 'refused' } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const rows = await inTenant('t1', () => AdminAction.find({ action: /^CRYPTO_SCREENING_HOLD_/ }).sort({ createdAt: 1 }).lean());
    assert.deepEqual(rows.map((r) => [r.action, r.resourceId, r.after?.decision]), [
      ['CRYPTO_SCREENING_HOLD_RELEASE', String(a._id), 'released'],
      ['CRYPTO_SCREENING_HOLD_RETURN', String(b._id), 'returned'],
    ]);
    assert.equal(rows[1].after.reason, 'refused');
    assert.ok(rows.every((r) => String(r.tenantId) === String(T1) && r.actorKind === 'staff'));
  });
});

describe('noncustodial tenant: no manual platform balance change', () => {
  test('balance credit, debit and bonus are refused with 410 CUSTODIAL_DISABLED; a custodial tenant is unchanged', async () => {
    for (const type of ['credit', 'debit', 'bonus']) {
      const res = await request(HOSTS.nc, `/api/admin/users/${players.nc._id}/balance`, {
        method: 'PATCH', token: staff.nc.finance, body: { amount: 10, type, requestId: randomUUID() },
      });
      assert.equal(res.status, 410, res.text);
      assert.equal(res.body.error.code, 'CUSTODIAL_DISABLED');
    }
    assert.equal(await balanceOf('nc'), START_BALANCE);
    assert.equal(await inTenant('nc', () => Transaction.countDocuments({})), 0);

    const ok = await request(HOSTS.t1, `/api/admin/users/${players.t1._id}/balance`, {
      method: 'PATCH', token: staff.t1.finance, body: { amount: 10, type: 'credit', requestId: randomUUID() },
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(await balanceOf('t1'), START_BALANCE + 10);
  });

  test('bonus forfeit is refused for a noncustodial tenant', async () => {
    const w = await inTenant('nc', () => BonusWagering.create({
      userId: players.nc._id, source: 'admin_adjustment', bonusAmount: 100, wageringRequired: 3500,
      multiplier: 35, deadline: new Date(Date.now() + 86400e3), status: 'active',
    }));
    const res = await request(HOSTS.nc, `/api/admin/users/${players.nc._id}/bonuses/${w._id}/forfeit`, {
      method: 'POST', token: staff.nc.finance, body: { requestId: randomUUID() },
    });
    assert.equal(res.status, 410, res.text);
    assert.equal(res.body.error.code, 'CUSTODIAL_DISABLED');
    assert.equal((await inTenant('nc', () => BonusWagering.findById(w._id).lean())).status, 'active');
    assert.equal(await balanceOf('nc'), START_BALANCE);
  });

  test('a screening hold of a noncustodial tenant is never credited to a platform balance', async () => {
    const d = await held('nc');
    const res = await request(HOSTS.nc, `${base}/${d._id}/release`, { method: 'POST', token: staff.nc.finance });
    assert.equal(res.status, 410, res.text);
    assert.equal(res.body.error.code, 'CUSTODIAL_DISABLED');
    assert.equal(await balanceOf('nc'), START_BALANCE);
    assert.equal((await inTenant('nc', () => CryptoDeposit.findById(d._id).lean())).status, 'screening_held');
  });
});
