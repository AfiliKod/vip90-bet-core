// Tournaments in multi mode (row M6): a tenant cannot see, join, score or be paid from another
// tenant's tournament.
//
// TENANCY_MODE=multi, TENANCY_ENFORCEMENT=enforce, two custodial tenants on two hosts, the REAL
// app (server/src/app.js) served on 127.0.0.1 and driven over HTTP with the tenant Host header,
// in the style of multiOperatorMatrix.test.js. Tenant admins use tenant StaffAccount tokens.
//
// The env is set before the src modules are imported: app.js and several models read
// NODE_ENV / TENANCY_MODE at module load.
const savedEnv = {};
for (const key of ['NODE_ENV', 'TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'ADMIN_ALLOWED_IPS', 'CLIENT_URL']) {
  savedEnv[key] = process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.CLIENT_URL = 'https://platform.tournaments.example.com';
process.env.JWT_SECRET ||= 'm6-tournaments-player-secret';
process.env.JWT_REFRESH_SECRET ||= 'm6-tournaments-refresh-secret';
process.env.JWT_STAFF_SECRET ||= 'm6-tournaments-staff-secret';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'c'.repeat(64);
delete process.env.ADMIN_ALLOWED_IPS;

import http from 'node:http';
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { default: User } = await import('../src/models/User.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { default: Transaction } = await import('../src/models/Transaction.js');
const { default: CasinoRound } = await import('../src/models/CasinoRound.js');
const { default: Tournament } = await import('../src/models/Tournament.js');
const { default: TournamentEntry } = await import('../src/models/TournamentEntry.js');
const { default: StaffAccount } = await import('../src/models/StaffAccount.js');
const { default: Role } = await import('../src/models/Role.js');
const { default: RoleAssignment } = await import('../src/models/RoleAssignment.js');
const { default: Permission } = await import('../src/models/Permission.js');
const { runWithTenant, runAsPlatform } = await import('../src/tenancy/context.js');
const { createApp } = await import('../src/app.js');
const { clearDomainHostCache } = await import('../src/middleware/tenantHost.js');
const { signAccess } = await import('../src/services/session.js');
const { signStaffAccess } = await import('../src/services/staffSession.js');
const { runTournamentsTickOnce } = await import('../src/jobs/tournaments.js');
const { default: userUniqueMigration } = await import('../migrations/0010_tenancy_user_unique_per_tenant.js');
const { default: tournamentIndexesMigration } = await import('../migrations/0016_tenancy_compound_indexes_tournaments.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_m6_tournaments';

const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const HOST1 = 'one.tournaments.example.com';
const HOST2 = 'two.tournaments.example.com';
// Test identities are built at runtime: the public tree carries no address literals.
const mailOf = (local) => [local, 'example.invalid'].join('@');
const START_BALANCE = 1000;
const ENTRY_FEE = 100;

let server;
let port;
const players = {}; // 't1' | 't2' -> { user, token }
const staff = {};   // 't1' | 't2' -> token
const tournaments = {}; // 't1' | 't2' -> id

/** Real HTTP request on 127.0.0.1 with a Host header; a 5xx is a failure. */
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

const balanceOf = (tenant, user) => runWithTenant(tenant, async () => (await User.findById(user._id).lean()).balance);

async function tenantAdmin(tenant, label) {
  const permissionIds = await Promise.all(['admin:settings:read', 'admin:settings:write'].map(async (key) => (
    await Permission.findOneAndUpdate({ key }, { $setOnInsert: { key, name: key, category: 'settings' } }, { upsert: true, new: true })
  )._id));
  const role = await Role.create({ name: `m6_${label}_admin`, displayName: `M6 ${label} admin`, permissions: permissionIds, scopeType: 'tenant', scopeId: tenant });
  const account = await StaffAccount.create({ email: mailOf(`m6.${label}`), username: `m6_${label}`, password: 'pwd', status: 'active' });
  await RoleAssignment.create({ staffId: account._id, roleId: role._id, scopeType: 'tenant', scopeId: tenant });
  return signStaffAccess(account, { scopeType: 'tenant', scopeId: tenant, amr: ['pwd', 'otp'] });
}

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await userUniqueMigration.up();
  clearDomainHostCache();
  await Tenant.create([
    { _id: T1, key: 'm6-one', name: 'M6 One', status: 'active' },
    { _id: T2, key: 'm6-two', name: 'M6 Two', status: 'active' },
  ]);
  await Domain.create([
    { host: HOST1, tenantId: T1, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
    { host: HOST2, tenantId: T2, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
  ]);
  for (const [label, tenant] of [['t1', T1], ['t2', T2]]) {
    // Same username at both tenants: identities are per tenant.
    const user = await runWithTenant(tenant, () => User.create({
      username: 'm6_player', email: mailOf('m6.player'), password: 'M6#Password1', balance: START_BALANCE,
    }));
    players[label] = { user, token: signAccess(user) };
    staff[label] = await tenantAdmin(tenant, label);
  }

  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = server.address().port;
});

after(async () => {
  // Audit rows of the last admin calls are written after the response.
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

describe('M6: tournaments stay inside the tenant', () => {
  test('each tenant admin creates and publishes a tournament on its own host (staff token)', async () => {
    const now = Date.now();
    for (const [label, host] of [['t1', HOST1], ['t2', HOST2]]) {
      const created = await request(host, '/api/admin/tournaments', { method: 'POST', token: staff[label], body: {
        title: `M6 ${label} race`, scope: 'casino', scoring: 'wager',
        startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3_600_000).toISOString(),
        entryFee: ENTRY_FEE, poolContributionPct: 100, guaranteedPool: 0, prizePercents: [100],
      } });
      assert.equal(created.status, 201, created.text);
      tournaments[label] = created.body.tournament.id;
      const published = await request(host, `/api/admin/tournaments/${tournaments[label]}/publish`, { method: 'POST', token: staff[label] });
      assert.equal(published.status, 200, published.text);
    }
    const stored = await runAsPlatform('m6: tournament owners', () => Tournament.find({}).lean());
    assert.deepEqual(
      Object.fromEntries(stored.map((t) => [String(t._id), String(t.tenantId)])),
      { [tournaments.t1]: String(T1), [tournaments.t2]: String(T2) },
    );
  });

  test('a tenant admin cannot read or act on another tenant\'s tournament', async () => {
    const id = tournaments.t1;
    assert.equal((await request(HOST2, `/api/admin/tournaments/${id}`, { token: staff.t2 })).status, 404);
    const list = await request(HOST2, '/api/admin/tournaments', { token: staff.t2 });
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(list.body.items.map((t) => t.id), [tournaments.t2]);
    for (const [method, path, body] of [
      ['PATCH', `/api/admin/tournaments/${id}`, { title: 'Taken over' }],
      ['POST', `/api/admin/tournaments/${id}/refresh`],
      ['POST', `/api/admin/tournaments/${id}/end`],
      ['POST', `/api/admin/tournaments/${id}/settle`],
      ['POST', `/api/admin/tournaments/${id}/cancel`],
      ['DELETE', `/api/admin/tournaments/${id}`],
    ]) {
      const res = await request(HOST2, path, { method, body, token: staff.t2 });
      assert.equal(res.status, 404, `${method} ${path}: ${res.text}`);
    }
    // A T1 staff token is refused on T2's host.
    const cross = await request(HOST2, `/api/admin/tournaments/${id}`, { token: staff.t1 });
    assert.equal(cross.status, 403, cross.text);
    const t = await runWithTenant(T1, () => Tournament.findById(id).lean());
    assert.equal(t.title, 'M6 t1 race');
    assert.equal(t.status, 'published');
  });

  test('players see only their own tenant\'s tournaments', async () => {
    const own = await request(HOST2, '/api/tournaments?phase=running');
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(own.body.items.map((t) => t.id), [tournaments.t2]);
    assert.equal((await request(HOST2, `/api/tournaments/${tournaments.t1}`)).status, 404);
    assert.equal((await request(HOST1, `/api/tournaments/${tournaments.t1}`)).status, 200);
  });

  test('a player cannot join another tenant\'s tournament; the own join debits the own tenant only', async () => {
    const cross = await request(HOST2, `/api/tournaments/${tournaments.t1}/join`, { method: 'POST', token: players.t2.token });
    assert.equal(cross.status, 404, cross.text);
    // A T1 player token is not accepted on T2's host.
    const wrongHost = await request(HOST2, `/api/tournaments/${tournaments.t2}/join`, { method: 'POST', token: players.t1.token });
    assert.equal(wrongHost.status, 401, wrongHost.text);
    assert.equal(await balanceOf(T2, players.t2.user), START_BALANCE);
    assert.equal(await runAsPlatform('m6: no cross entries', () => TournamentEntry.countDocuments({})), 0);

    for (const [label, host, tenant] of [['t1', HOST1, T1], ['t2', HOST2, T2]]) {
      const joined = await request(host, `/api/tournaments/${tournaments[label]}/join`, { method: 'POST', token: players[label].token });
      assert.equal(joined.status, 201, joined.text);
      assert.equal(await balanceOf(tenant, players[label].user), START_BALANCE - ENTRY_FEE);
    }
    const fees = await runAsPlatform('m6: entry fee ledger', () => Transaction.find({ type: 'tournament_entry' }).lean());
    assert.equal(fees.length, 2);
    for (const tx of fees) {
      const label = String(tx.userId) === String(players.t1.user._id) ? 't1' : 't2';
      assert.equal(String(tx.tenantId), String(label === 't1' ? T1 : T2));
      assert.equal(String(tx.referenceId), tournaments[label]);
    }
    const entries = await runAsPlatform('m6: entries', () => TournamentEntry.find({}).lean());
    for (const e of entries) {
      const owner = String(e.tournamentId) === tournaments.t1 ? T1 : T2;
      assert.equal(String(e.tenantId), String(owner));
    }
  });

  test('scores count only the tournament tenant\'s play (per-tenant job, enforce mode)', async () => {
    // Play recorded after the joins (a score counts from the player's join time).
    const round = (userId, bet) => ({
      userId, gameId: 'm6-slot', bet, payout: 0, net: -bet, balanceBefore: 900, balanceAfter: 900 - bet, currency: 'USD',
    });
    // The T1 player's own play, and a row carrying the same user id stamped for T2: it must not count at T1.
    await runWithTenant(T1, () => CasinoRound.create(round(players.t1.user._id, 40)));
    await runWithTenant(T2, () => CasinoRound.create([round(players.t1.user._id, 500), round(players.t2.user._id, 7)]));
    // The currency the tournament was created in (the tenant's active currency).
    const currency = (await runWithTenant(T1, () => Tournament.findById(tournaments.t1).lean())).currency;
    if (currency !== 'USD') {
      await runAsPlatform('m6: align currency', () => CasinoRound.updateMany({ gameId: 'm6-slot' }, { $set: { currency } }));
    }

    const results = await runTournamentsTickOnce({ now: new Date(Date.now() + 5_000) });
    for (const r of results) assert.equal(r.error, undefined, `tenant ${r.tenantId}: ${r.error?.message}`);
    assert.deepEqual(results.map((r) => r.result.refreshed), [1, 1]);

    const scoreOf = async (tenant, label) => runWithTenant(tenant, async () => (
      await TournamentEntry.findOne({ tournamentId: tournaments[label], userId: players[label].user._id }).lean()
    ).score);
    assert.equal(await scoreOf(T1, 't1'), 40);
    assert.equal(await scoreOf(T2, 't2'), 7);
  });

  test('prizes are paid only by the owning tenant, to its own player', async () => {
    const ended = await request(HOST1, `/api/admin/tournaments/${tournaments.t1}/end`, { method: 'POST', token: staff.t1 });
    assert.equal(ended.status, 200, ended.text);
    assert.equal(ended.body.tournament.status, 'finished');

    // T2's admin cannot pay T1's prizes.
    const cross = await request(HOST2, `/api/admin/tournaments/${tournaments.t1}/settle`, { method: 'POST', token: staff.t2 });
    assert.equal(cross.status, 404, cross.text);
    assert.equal(await balanceOf(T1, players.t1.user), START_BALANCE - ENTRY_FEE);

    const settled = await request(HOST1, `/api/admin/tournaments/${tournaments.t1}/settle`, { method: 'POST', token: staff.t1 });
    assert.equal(settled.status, 200, settled.text);
    assert.equal(settled.body.paid, 1);
    assert.equal(settled.body.total, ENTRY_FEE);
    assert.equal(await balanceOf(T1, players.t1.user), START_BALANCE);
    assert.equal(await balanceOf(T2, players.t2.user), START_BALANCE - ENTRY_FEE);

    const prizes = await runAsPlatform('m6: prize ledger', () => Transaction.find({ type: 'tournament_prize' }).lean());
    assert.equal(prizes.length, 1);
    assert.equal(String(prizes[0].tenantId), String(T1));
    assert.equal(String(prizes[0].userId), String(players.t1.user._id));
  });
});

describe('M6: tournament indexes', () => {
  test('0016 builds the tenant compound indexes of Tournament and TournamentEntry, idempotently', async () => {
    for (let run = 0; run < 2; run += 1) await tournamentIndexesMigration.up();
    const names = async (model) => (await model.collection.listIndexes().toArray()).map((i) => i.name);
    const entryIndexes = await names(TournamentEntry);
    for (const name of ['tenant_tournamentId_userId_uniq', 'tenant_tournamentId_score', 'tenant_userId_createdAt']) {
      assert.ok(entryIndexes.includes(name), `tournamententries.${name}`);
    }
    const tournamentIndexes = await names(Tournament);
    for (const name of ['tenant_status_endsAt', 'tenant_startsAt']) {
      assert.ok(tournamentIndexes.includes(name), `tournaments.${name}`);
    }
  });
});
