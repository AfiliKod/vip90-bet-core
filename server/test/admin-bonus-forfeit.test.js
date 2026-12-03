/**
 * Admin — cancel (forfeit) one bonus of a player.
 *
 * GET  /admin/users/:id/bonuses
 * POST /admin/users/:id/bonuses/:wageringId/forfeit  { note, requestId }
 *
 * The forfeit claims exactly one `active` wagering, debits what is left of it
 * (never more than the balance), writes a `bonus_forfeit` ledger row and
 * recomputes the `bonusBalance` mirror in one transaction (replica set needed).
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Role from '../src/models/Role.js';
import Permission from '../src/models/Permission.js';
import Transaction from '../src/models/Transaction.js';
import BonusWagering from '../src/models/BonusWagering.js';
import Promotion from '../src/models/Promotion.js';
import AdminAction from '../src/models/AdminAction.js';
import { listUserBonuses, forfeitUserBonus } from '../src/controllers/admin.js';
import { initDefaultPermissions, initDefaultRoles } from '../src/services/permissions.js';
import { getLockedAmount } from '../src/services/wagering.js';
import adminRouter from '../src/routes/admin.js';

// Fixture addresses on a reserved test domain.
const addr = (name) => `${name}@example.test`;

function fakeRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.body = null;
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

async function forfeit(userId, wageringId, validated, adminId) {
  const req = { params: { id: String(userId), wageringId: String(wageringId) }, validated, body: validated, user: { id: adminId } };
  const res = fakeRes();
  let err = null;
  await forfeitUserBonus(req, res, (e) => { err = e; });
  return { req, res, err };
}

async function list(userId, adminId) {
  const req = { params: { id: String(userId) }, query: {}, user: { id: adminId } };
  const res = fakeRes();
  let err = null;
  await listUserBonuses(req, res, (e) => { err = e; });
  return { res, err };
}

function routeLayer(method, path) {
  const layer = adminRouter.stack.find(l => l.route?.path === path && l.route.methods[method]);
  assert.ok(layer, `${method.toUpperCase()} ${path} route missing`);
  return layer.route.stack;
}

// Runs the route's own middleware chain (permission → demo block → audit →
// validate → controller) the way Express would, stopping at the first error.
async function runRoute(stack, req) {
  const res = fakeRes();
  let err = null;
  for (const layer of stack) {
    let advanced = false;
    await layer.handle(req, res, (e) => { if (e) err = e; else advanced = true; });
    if (err || !advanced) break;
  }
  if (err) res.statusCode = err.status || 500;
  res.emit('finish');
  return { res, err };
}

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 20));
  }
  return null;
}

function wagering(userId, bonusAmount, extra = {}) {
  return BonusWagering.create({
    userId,
    source: 'promotion',
    bonusAmount,
    wageringRequired: bonusAmount * 35,
    wageringProgress: 0,
    status: 'active',
    ...extra,
  });
}

describe('Admin — forfeit one bonus', () => {
  let admin;

  before(async () => {
    await mongoose.connect('mongodb://localhost:27017/betzone_test_admin_bonus_forfeit');
    await Transaction.syncIndexes();
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await User.deleteMany({});
    await Transaction.deleteMany({});
    await BonusWagering.deleteMany({});
    await Promotion.deleteMany({});
    await AdminAction.deleteMany({});
    admin = await User.create({ username: 'admin1', email: addr('adm'), password: 'x', role: 'admin' });
  });

  it('forfeits only the targeted bonus: 1500 with 1000+500 → balance 500, locked 500', async () => {
    const u = await User.create({ username: 'player1', email: addr('p1'), password: 'x', balance: 1500, bonusBalance: 1500 });
    const welcome = await wagering(u._id, 1000);
    const trial = await wagering(u._id, 500);

    const r = await forfeit(u._id, welcome._id, { note: 'no deposit', requestId: crypto.randomUUID() }, admin._id);
    assert.equal(r.err, null, r.err?.message);
    assert.equal(r.res.body.duplicate, false);
    assert.equal(r.res.body.deducted, 1000);

    const after = await User.findById(u._id);
    assert.equal(after.balance, 500);
    assert.equal(after.bonusBalance, 500);
    assert.equal(await getLockedAmount(u._id), 500);

    const w1 = await BonusWagering.findById(welcome._id);
    assert.equal(w1.status, 'forfeited');
    assert.equal(w1.forfeitedAmount, 1000);
    assert.equal(String(w1.forfeitedBy), String(admin._id));
    assert.ok(w1.forfeitedAt);
    assert.equal((await BonusWagering.findById(trial._id)).status, 'active');

    const txs = await Transaction.find({ userId: u._id });
    assert.equal(txs.length, 1);
    assert.equal(txs[0].type, 'bonus_forfeit');
    assert.equal(txs[0].amount, -1000);
    assert.equal(txs[0].balanceBefore, 1500);
    assert.equal(txs[0].balanceAfter, 500);
    assert.equal(txs[0].source, 'admin');
    assert.equal(txs[0].note, 'no deposit');
    assert.equal(String(txs[0].createdBy), String(admin._id));
    assert.equal(String(txs[0].metadata.wageringId), String(welcome._id));
  });

  it('debits only what is left of the bonus (partially wagered)', async () => {
    const u = await User.create({ username: 'player2', email: addr('p2'), password: 'x', balance: 2000 });
    const w = await wagering(u._id, 1000, { wageringRequired: 1000, wageringProgress: 250 });

    const r = await forfeit(u._id, w._id, { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(r.err, null, r.err?.message);
    assert.equal(r.res.body.deducted, 750);
    assert.equal((await User.findById(u._id)).balance, 1250);
  });

  it('balance below the bonus: debits only the balance, never below 0', async () => {
    const u = await User.create({ username: 'player3', email: addr('p3'), password: 'x', balance: 300, bonusBalance: 1000 });
    const w = await wagering(u._id, 1000);

    const r = await forfeit(u._id, w._id, { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(r.err, null, r.err?.message);
    assert.equal(r.res.body.deducted, 300);
    const after = await User.findById(u._id);
    assert.equal(after.balance, 0);
    assert.equal(after.bonusBalance, 0);
    const tx = await Transaction.findOne({ userId: u._id });
    assert.equal(tx.amount, -300);
    assert.equal(tx.metadata.forfeitAmount, 1000);
  });

  it('zero balance: the bonus is still cancelled, no ledger row', async () => {
    const u = await User.create({ username: 'player3b', email: addr('p3b'), password: 'x', balance: 0, bonusBalance: 1000 });
    const w = await wagering(u._id, 1000);
    const requestId = crypto.randomUUID();

    const r = await forfeit(u._id, w._id, { requestId }, admin._id);
    assert.equal(r.err, null, r.err?.message);
    assert.equal(r.res.body.deducted, 0);
    assert.equal((await BonusWagering.findById(w._id)).status, 'forfeited');
    assert.equal(await Transaction.countDocuments({ userId: u._id }), 0);
    assert.equal((await User.findById(u._id)).bonusBalance, 0);

    const again = await forfeit(u._id, w._id, { requestId }, admin._id);
    assert.equal(again.err, null, again.err?.message);
    assert.equal(again.res.body.duplicate, true);
  });

  it('same requestId twice: debited once, second call returns the first result', async () => {
    const u = await User.create({ username: 'player4', email: addr('p4'), password: 'x', balance: 1500 });
    const w = await wagering(u._id, 1000);
    const requestId = crypto.randomUUID();

    const first = await forfeit(u._id, w._id, { requestId }, admin._id);
    assert.equal(first.err, null, first.err?.message);
    const second = await forfeit(u._id, w._id, { requestId }, admin._id);
    assert.equal(second.err, null, second.err?.message);
    assert.equal(second.res.body.duplicate, true);
    assert.equal(second.res.body.deducted, 1000);
    assert.equal(String(second.res.body.transaction._id), String(first.res.body.transaction._id));

    assert.equal((await User.findById(u._id)).balance, 500);
    assert.equal(await Transaction.countDocuments({ userId: u._id }), 1);
  });

  it('same requestId concurrently: only one debit', async () => {
    const u = await User.create({ username: 'player5', email: addr('p5'), password: 'x', balance: 1500 });
    const w = await wagering(u._id, 1000);
    const requestId = crypto.randomUUID();

    const results = await Promise.all([
      forfeit(u._id, w._id, { requestId }, admin._id),
      forfeit(u._id, w._id, { requestId }, admin._id),
    ]);
    for (const r of results) assert.equal(r.err, null, r.err?.message);
    assert.deepEqual(results.map(r => r.res.body.duplicate).sort(), [false, true]);
    assert.equal((await User.findById(u._id)).balance, 500);
    assert.equal(await Transaction.countDocuments({ userId: u._id }), 1);
  });

  it('a bonus that is not active answers 409 and changes nothing', async () => {
    const u = await User.create({ username: 'player6', email: addr('p6'), password: 'x', balance: 1500 });
    const w = await wagering(u._id, 1000, { status: 'completed' });

    const r = await forfeit(u._id, w._id, { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(r.err?.status, 409);
    assert.equal(r.err?.code, 'BONUS_NOT_ACTIVE');
    assert.equal((await User.findById(u._id)).balance, 1500);
    assert.equal((await BonusWagering.findById(w._id)).status, 'completed');

    // A different requestId on an already forfeited bonus is also 409.
    const w2 = await wagering(u._id, 200);
    await forfeit(u._id, w2._id, { requestId: crypto.randomUUID() }, admin._id);
    const again = await forfeit(u._id, w2._id, { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(again.err?.status, 409);
    assert.equal((await User.findById(u._id)).balance, 1300);
  });

  it("another player's bonus, an unknown player or a malformed id answers 404", async () => {
    const owner = await User.create({ username: 'owner', email: addr('o'), password: 'x', balance: 1000 });
    const other = await User.create({ username: 'other', email: addr('x'), password: 'x', balance: 1000 });
    const w = await wagering(owner._id, 1000);

    const r = await forfeit(other._id, w._id, { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(r.err?.status, 404);
    assert.equal(r.err?.code, 'NOT_FOUND');
    assert.equal((await BonusWagering.findById(w._id)).status, 'active');
    assert.equal((await User.findById(owner._id)).balance, 1000);
    assert.equal((await User.findById(other._id)).balance, 1000);

    const ghost = await forfeit(new mongoose.Types.ObjectId(), w._id, { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(ghost.err?.status, 404);
    const bad = await forfeit(owner._id, 'not-an-id', { requestId: crypto.randomUUID() }, admin._id);
    assert.equal(bad.err?.status, 404);
  });

  it('lists active and recent bonuses with promotion title and the exact debit preview', async () => {
    const u = await User.create({ username: 'player7', email: addr('p7'), password: 'x', balance: 1200 });
    const promo = await Promotion.create({ title: 'Welcome', type: 'welcome', amount: 1000 });
    const welcome = await wagering(u._id, 1000, { promotionId: promo._id });
    const trial = await wagering(u._id, 500, { wageringRequired: 500, wageringProgress: 100 });
    await wagering(u._id, 50, { status: 'converted' });

    const r = await list(u._id, admin._id);
    assert.equal(r.err, null, r.err?.message);
    const { bonuses } = r.res.body;
    assert.equal(bonuses.length, 3);
    assert.deepEqual(bonuses.slice(0, 2).map(b => b.status), ['active', 'active']);
    const wb = bonuses.find(b => b.id === String(welcome._id));
    assert.equal(wb.promotionTitle, 'Welcome');
    assert.equal(wb.bonusAmount, 1000);
    assert.equal(wb.wageringRequired, 35000);
    assert.equal(wb.forfeitPreview, 1000);
    const tb = bonuses.find(b => b.id === String(trial._id));
    assert.equal(tb.forfeitPreview, 400);
    assert.equal(tb.promotionTitle, null);
    assert.equal(bonuses.find(b => b.status === 'converted').forfeitPreview, null);

    // Preview is capped at the balance.
    await User.updateOne({ _id: u._id }, { $set: { balance: 300 } });
    const capped = await list(u._id, admin._id);
    assert.equal(capped.res.body.bonuses.find(b => b.id === String(welcome._id)).forfeitPreview, 300);

    const missing = await list(new mongoose.Types.ObjectId(), admin._id);
    assert.equal(missing.err?.status, 404);
  });

  describe('route wiring', () => {
    const LIST = '/users/:id/bonuses';
    const FORFEIT = '/users/:id/bonuses/:wageringId/forfeit';

    beforeEach(async () => {
      await Permission.deleteMany({});
      await Role.deleteMany({});
      await initDefaultPermissions();
      await initDefaultRoles();
    });

    it('both routes require admin:users:balance; forfeit also blocks the demo admin', async () => {
      const u = await User.create({ username: 'player8', email: addr('p8'), password: 'x', balance: 1000 });
      const w = await wagering(u._id, 1000);
      const noPerm = await User.create({ username: 'noperm', email: addr('np'), password: 'x', role: 'admin' });

      const listed = await runRoute(routeLayer('get', LIST), { params: { id: String(u._id) }, query: {}, user: { id: noPerm._id } });
      assert.equal(listed.err?.status, 403);
      assert.equal(listed.err?.code, 'FORBIDDEN');

      const body = { requestId: crypto.randomUUID() };
      const params = { id: String(u._id), wageringId: String(w._id) };
      const denied = await runRoute(routeLayer('post', FORFEIT), { params, body, headers: {}, user: { id: noPerm._id } });
      assert.equal(denied.err?.status, 403);
      assert.equal(denied.err?.code, 'FORBIDDEN');

      const superAdmin = await Role.findOne({ name: 'super_admin' });
      const demo = await User.create({ username: 'demoadm', email: addr('demo'), password: 'x', role: 'admin', roles: [superAdmin._id], isDemoAdmin: true });
      const blocked = await runRoute(routeLayer('post', FORFEIT), { params, body, headers: {}, user: { id: demo._id } });
      assert.equal(blocked.err?.status, 403);
      assert.equal(blocked.err?.code, 'DEMO_ADMIN_READONLY');

      assert.equal((await BonusWagering.findById(w._id)).status, 'active');
      assert.equal((await User.findById(u._id)).balance, 1000);
    });

    it('rejects a body without a valid requestId', async () => {
      const superAdmin = await Role.findOne({ name: 'super_admin' });
      const sa = await User.create({ username: 'sa0', email: addr('sa0'), password: 'x', role: 'admin', roles: [superAdmin._id] });
      const u = await User.create({ username: 'player9b', email: addr('p9b'), password: 'x', balance: 1000 });
      const w = await wagering(u._id, 1000);
      const r = await runRoute(routeLayer('post', FORFEIT), {
        params: { id: String(u._id), wageringId: String(w._id) }, body: { note: 'x' }, headers: {}, user: { id: sa._id, username: 'sa0' },
      });
      assert.equal(r.res.statusCode, 400);
      assert.equal(r.res.body.error.code, 'VALIDATION_ERROR');
      assert.equal((await BonusWagering.findById(w._id)).status, 'active');
    });

    it('a permitted admin forfeits through the route and a BONUS_FORFEIT audit row is written', async () => {
      const superAdmin = await Role.findOne({ name: 'super_admin' });
      const sa = await User.create({ username: 'sa1', email: addr('sa1'), password: 'x', role: 'admin', roles: [superAdmin._id] });
      const u = await User.create({ username: 'player9', email: addr('p9'), password: 'x', balance: 1500 });
      const w = await wagering(u._id, 1000);
      await wagering(u._id, 500);

      const requestId = crypto.randomUUID();
      const r = await runRoute(routeLayer('post', FORFEIT), {
        params: { id: String(u._id), wageringId: String(w._id) },
        body: { note: 'claimed without deposit', requestId },
        headers: {},
        user: { id: sa._id, username: 'sa1' },
      });
      assert.equal(r.err, null, r.err?.message);
      assert.equal(r.res.body.deducted, 1000);
      assert.equal((await User.findById(u._id)).balance, 500);

      const row = await waitFor(() => AdminAction.findOne({ action: 'BONUS_FORFEIT' }));
      assert.ok(row, 'BONUS_FORFEIT audit row missing');
      assert.equal(row.resourceId, String(u._id));
      assert.equal(String(row.actorId), String(sa._id));
      assert.equal(row.success, true);
      assert.equal(row.after.wageringId, String(w._id));
      assert.equal(row.after.deducted, 1000);
      assert.equal(row.after.requestId, requestId);
      assert.equal(row.after.note, 'claimed without deposit');
    });
  });
});
