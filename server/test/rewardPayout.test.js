// Reward payouts (docs/product/13-product-module-api.md#reward-payouts): every CORE reward credit
// (tournament prize, tournament refund, promotion bonus) goes through services/rewardPayout.js.
// A custodial tenant keeps its ledger credit; a noncustodial tenant whose module declares
// `rewardPayout` gets a RewardPayout row delivered to the hook, exactly once, retryable.
//
// Multi mode, enforce: tenant NC is entitled to a fake noncustodial module, tenant CU is custodial.
const saved = {};
for (const key of ['TENANCY_MODE', 'TENANCY_ENFORCEMENT']) saved[key] = process.env[key];
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { default: User } = await import('../src/models/User.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Transaction } = await import('../src/models/Transaction.js');
const { default: Tournament } = await import('../src/models/Tournament.js');
const { default: TournamentEntry } = await import('../src/models/TournamentEntry.js');
const { default: Promotion } = await import('../src/models/Promotion.js');
const { default: BonusWagering } = await import('../src/models/BonusWagering.js');
const { default: RewardPayout } = await import('../src/models/RewardPayout.js');
const { default: TenantDailyStat } = await import('../src/models/TenantDailyStat.js');
const { runWithTenant, runAsPlatform } = await import('../src/tenancy/context.js');
const { extensions, createExtensionRegistry } = await import('../src/extensions/index.js');
const { joinTournament, settleTournament, cancelTournament } = await import('../src/services/tournaments/service.js');
const { claim } = await import('../src/controllers/promotions.js');
const { retryDueRewardPayouts, retryRewardPayoutNow, resolveRewardRoute, recordRewardPayoutForfeit } = await import('../src/services/rewardPayout.js');
const { rewardRestrictions, tournamentRestriction, promotionRestriction, chargesEntryFee } = await import('../src/services/rewardRestrictions.js');
const { adminList: adminTournamentList } = await import('../src/controllers/tournaments.js');
const { listPromotions } = await import('../src/controllers/admin.js');
const { normalizeModuleDailyRows } = await import('../src/services/tenantDailyStat.js');
const { runRewardPayoutsOnce } = await import('../src/jobs/rewardPayouts.js');
const { aggregateTenantDailyStat, rewardFigures } = await import('../src/services/tenantDailyStat.js');
const { getActiveCurrency } = await import('../src/currency/index.js');
const { default: userUniqueMigration } = await import('../migrations/0010_tenancy_user_unique_per_tenant.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_reward_payout';
const NC = new mongoose.Types.ObjectId();
const CU = new mongoose.Types.ObjectId();
const H = 3600e3;
const mailOf = (local) => [local, 'example.invalid'].join('@');

// The fake module: noncustodial for its entitled tenants, its hook records every call.
const calls = [];
let hookFails = 0;
extensions.register({
  key: 'rp-test',
  productMode: (tenant) => (tenant?.entitlements?.modules?.includes('rp-test')
    ? { mode: 'noncustodial', disabledApiPrefixes: [] } : null),
  rewardPayout: async (payout) => {
    calls.push(payout);
    if (hookFails > 0) {
      hookFails -= 1;
      throw Object.assign(new Error('rewards pool not configured'), { code: 'REWARDS_DISABLED' });
    }
    return { ref: `ref-${payout.idempotencyKey}` };
  },
});

let seq = 0;
let currency;
const inTenant = (tenant, fn) => runWithTenant(tenant, fn);
const player = (tenant, balance = 1000) => inTenant(tenant, () => {
  seq += 1;
  return User.create({ username: `rp_player${seq}`, email: mailOf(`rp${seq}`), password: 'x'.repeat(60), balance });
});
const tournament = (tenant, over = {}) => inTenant(tenant, () => Tournament.create({
  title: 'Race', scope: 'casino', scoring: 'wager', currency, status: 'published',
  startsAt: new Date(Date.now() - H), endsAt: new Date(Date.now() + H),
  entryFee: 0, poolContributionPct: 0, poolPerEntry: 0, guaranteedPool: 500, prizePercents: [100], ...over,
}));
/** A finished tournament with one pending winner. */
async function finishedWithWinner(tenant, prize = 500) {
  const u = await player(tenant, 0);
  const t = await tournament(tenant, { status: 'finished', prizePool: prize });
  await inTenant(tenant, () => TournamentEntry.create({ tournamentId: t._id, userId: u._id, username: u.username, rank: 1, prize, prizeStatus: 'pending' }));
  return { u, t };
}

describe('reward payouts', () => {
  before(async () => {
    await mongoose.connect(TEST_DB);
    await mongoose.connection.dropDatabase();
    await userUniqueMigration.up();
    await Tenant.create([
      { _id: NC, key: 'rp-nc', name: 'RP NC', status: 'active', entitlements: { modules: ['rp-test'] } },
      { _id: CU, key: 'rp-cu', name: 'RP CU', status: 'active' },
    ]);
    await Promise.all([Transaction, TournamentEntry, RewardPayout, TenantDailyStat].map((m) => m.init()));
    ({ code: currency } = await inTenant(NC, () => getActiveCurrency()));
  });
  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  beforeEach(async () => {
    calls.length = 0;
    hookFails = 0;
    await runAsPlatform('rp-test reset', () => Promise.all(
      [User, Transaction, Tournament, TournamentEntry, Promotion, BonusWagering, RewardPayout, TenantDailyStat].map((m) => m.deleteMany({})),
    ));
  });

  it('the registry routes by product mode and entitlement, and validates the hook', async () => {
    assert.deepEqual(await resolveRewardRoute({ tenantId: String(CU) }), { mode: 'custodial' });
    const nc = await resolveRewardRoute({ tenantId: String(NC) });
    assert.equal(nc.mode, 'noncustodial');
    assert.equal(nc.module, 'rp-test');
    assert.equal(nc.tenantId, String(NC));
    assert.equal(typeof nc.rewardPayout, 'function');

    const registry = createExtensionRegistry({ findTenant: async () => ({ _id: NC, entitlements: { modules: ['a'] } }) });
    assert.throws(() => registry.register({ key: 'bad', rewardPayout: 'x' }), /Invalid rewardPayout/);
    assert.deepEqual(await registry.rewardPayoutRoute(String(NC)), { mode: 'custodial' }, 'no productMode provider: no lookup, custodial');
    registry.register({ key: 'a', productMode: () => ({ mode: 'noncustodial', disabledApiPrefixes: [] }) });
    assert.deepEqual(await registry.rewardPayoutRoute(String(NC)),
      { mode: 'noncustodial', tenantId: String(NC), module: null, rewardPayout: null }, 'noncustodial without a hook');
  });

  it('custodial tenant: the prize is a ledger credit, exactly as before, and no payout row exists', async () => {
    const { u, t } = await finishedWithWinner(CU);
    const res = await inTenant(CU, () => settleTournament({ tournamentFilter: { _id: t._id }, adminId: null }));
    assert.deepEqual(res, { paid: 1, total: 500, remaining: 0 });
    const tx = await inTenant(CU, () => Transaction.find({ userId: u._id }).lean());
    assert.equal(tx.length, 1);
    assert.equal(tx[0].type, 'tournament_prize');
    assert.equal(tx[0].idempotencyKey, `tournament_prize_${t._id}_${u._id}`);
    assert.equal((await inTenant(CU, () => User.findById(u._id).lean())).balance, 500);
    assert.equal(await runAsPlatform('rp-test', () => RewardPayout.countDocuments({})), 0);
    assert.equal(calls.length, 0);
  });

  it('noncustodial tenant: the prize goes through the hook exactly once, never to the balance', async () => {
    const { u, t } = await finishedWithWinner(NC);
    const res = await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: t._id }, adminId: null }));
    assert.deepEqual(res, { paid: 1, total: 500, remaining: 0, payouts: { delivered: 1, failed: 0 } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].idempotencyKey, `tournament_prize_${t._id}_${u._id}`);
    assert.equal(calls[0].tenantId, String(NC));
    assert.equal(calls[0].userId, String(u._id));
    assert.equal(calls[0].kind, 'tournament_prize');
    assert.equal(calls[0].amount, 500);
    assert.equal(calls[0].currency, currency);
    assert.deepEqual(calls[0].source, { type: 'tournament', id: String(t._id) });
    assert.equal((await inTenant(NC, () => User.findById(u._id).lean())).balance, 0);
    assert.equal(await inTenant(NC, () => Transaction.countDocuments({})), 0);
    const row = await inTenant(NC, () => RewardPayout.findOne({}).lean());
    assert.equal(row.status, 'paid');
    assert.equal(row.moduleRef, `ref-tournament_prize_${t._id}_${u._id}`);

    // A second settle, a retry sweep and an admin retry pay nothing more.
    await assert.rejects(inTenant(NC, () => settleTournament({ tournamentFilter: { _id: t._id }, adminId: null })), { code: 'NOT_FINISHED' });
    assert.deepEqual(await inTenant(NC, () => retryDueRewardPayouts()), []);
    assert.equal(await inTenant(NC, () => retryRewardPayoutNow(row._id)), null);
    assert.equal(calls.length, 1);
  });

  it('a hook that throws leaves a visible, retryable payout; the retry uses the same key once', async () => {
    const { u, t } = await finishedWithWinner(NC);
    hookFails = 1;
    const res = await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: t._id }, adminId: null }));
    assert.deepEqual(res.payouts, { delivered: 0, failed: 1 });
    let row = await inTenant(NC, () => RewardPayout.findOne({}).lean());
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.deepEqual(row.lastError, { code: 'REWARDS_DISABLED', message: 'rewards pool not configured' });
    assert.ok(row.nextAttemptAt > new Date());
    const entry = await inTenant(NC, () => TournamentEntry.findOne({ userId: u._id }).lean());
    assert.equal(entry.prizeStatus, 'paid', 'the prize is claimed once; delivery is tracked by the payout');

    // Not due yet: the sweep leaves it; past the back-off the job delivers it.
    assert.deepEqual(await inTenant(NC, () => retryDueRewardPayouts()), []);
    const later = new Date(Date.now() + 2 * 60_000);
    const swept = await runRewardPayoutsOnce({ now: later });
    assert.deepEqual(swept.find((r) => String(r.tenantId) === String(NC)).result, { delivered: 1, failed: 0 });
    assert.deepEqual(swept.find((r) => String(r.tenantId) === String(CU)).result, { delivered: 0, failed: 0 });
    row = await inTenant(NC, () => RewardPayout.findOne({}).lean());
    assert.equal(row.status, 'paid');
    assert.equal(row.attempts, 2);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].idempotencyKey, calls[1].idempotencyKey);
    assert.equal(await inTenant(NC, () => RewardPayout.countDocuments({})), 1);
  });

  it('a delivery whose process died (lease expired) is delivered again, once', async () => {
    const { t } = await finishedWithWinner(NC);
    await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: t._id }, adminId: null }));
    // Simulate a crash between claim and answer: back to delivering with an expired lease.
    await inTenant(NC, () => RewardPayout.updateOne({}, { $set: { status: 'delivering', leaseUntil: new Date(Date.now() - 1000), paidAt: null } }));
    const results = await inTenant(NC, () => retryDueRewardPayouts());
    assert.deepEqual(results.map((r) => r.status), ['paid']);
    assert.equal(calls.length, 2, 'the hook sees the same key again and must treat it as a no-op');
    assert.equal(calls[0].idempotencyKey, calls[1].idempotencyKey);
  });

  it('noncustodial tenant: a paid entry is refused, a free-roll entry is accepted', async () => {
    const u = await player(NC, 1000);
    const paid = await tournament(NC, { entryFee: 100 });
    await assert.rejects(inTenant(NC, () => joinTournament({ tournamentFilter: { _id: paid._id }, userId: u._id })),
      { status: 409, code: 'PAID_ENTRY_UNAVAILABLE' });
    assert.equal(await inTenant(NC, () => TournamentEntry.countDocuments({})), 0);
    assert.equal((await inTenant(NC, () => User.findById(u._id).lean())).balance, 1000);
    const free = await tournament(NC);
    assert.deepEqual(await inTenant(NC, () => joinTournament({ tournamentFilter: { _id: free._id }, userId: u._id })),
      { participantCount: 1, prizePool: 500 });

    // The custodial tenant still takes the fee.
    const c = await player(CU, 1000);
    const cPaid = await tournament(CU, { entryFee: 100 });
    await inTenant(CU, () => joinTournament({ tournamentFilter: { _id: cPaid._id }, userId: c._id }));
    assert.equal((await inTenant(CU, () => User.findById(c._id).lean())).balance, 900);
  });

  it('a refund on a noncustodial tenant goes through the hook as tournament_refund', async () => {
    const u = await player(NC, 0);
    const t = await tournament(NC);
    // An entry paid before the tenant became noncustodial.
    await inTenant(NC, () => TournamentEntry.create({ tournamentId: t._id, userId: u._id, username: u.username, entryFeePaid: 25 }));
    assert.deepEqual(await inTenant(NC, () => cancelTournament({ tournamentFilter: { _id: t._id }, adminId: null })), { refunded: 1 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'tournament_refund');
    assert.equal(calls[0].amount, 25);
    assert.equal(calls[0].idempotencyKey, `tournament_refund_${t._id}_${u._id}`);
    assert.equal((await inTenant(NC, () => User.findById(u._id).lean())).balance, 0);
  });

  it('tenant isolation: a payout of tenant NC never touches tenant CU', async () => {
    const nc = await finishedWithWinner(NC);
    const cu = await finishedWithWinner(CU);
    hookFails = 1;
    await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: nc.t._id }, adminId: null }));
    await inTenant(CU, () => settleTournament({ tournamentFilter: { _id: cu.t._id }, adminId: null }));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].tenantId, String(NC));
    // CU's context sees no payout rows and its sweep delivers nothing of NC.
    assert.equal(await inTenant(CU, () => RewardPayout.countDocuments({})), 0);
    assert.deepEqual(await inTenant(CU, () => retryDueRewardPayouts({ now: new Date(Date.now() + H) })), []);
    assert.equal(calls.length, 1);
    // NC's tournament cannot be settled from CU.
    await assert.rejects(inTenant(CU, () => settleTournament({ tournamentFilter: { _id: nc.t._id }, adminId: null })), { code: 'NOT_FOUND' });
    const payouts = await runAsPlatform('rp-test', () => RewardPayout.find({}).lean());
    assert.deepEqual(payouts.map((p) => String(p.tenantId)), [String(NC)]);
    assert.equal((await inTenant(CU, () => User.findById(cu.u._id).lean())).balance, 500);
  });

  it('promotion claim on a noncustodial tenant hands the bonus and its wagering to the hook', async () => {
    const u = await player(NC, 0);
    const promo = await inTenant(NC, () => Promotion.create({ title: 'Reload', type: 'reload', amount: 50, wageringMultiplier: 20, deadlineDays: 7, isActive: true }));
    const welcome = await inTenant(NC, () => Promotion.create({ title: 'Welcome', type: 'welcome', amount: 100, isActive: true }));
    const call = (id) => new Promise((resolve) => {
      const req = { validated: { acceptedBonusTerms: true }, params: { id: String(id) }, user: { id: String(u._id) }, tenant: { id: String(NC) } };
      const res = { json: (body) => resolve({ body }) };
      inTenant(NC, () => claim(req, res, (error) => resolve({ error })));
    });

    const ok = await call(promo._id);
    assert.equal(ok.error, undefined, ok.error?.message);
    assert.equal(ok.body.payout.status, 'paid');
    assert.equal(ok.body.bonusAmount, 50);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'promotion_bonus');
    assert.equal(calls[0].idempotencyKey, `promo_claim_${promo._id}_${u._id}`);
    assert.equal(calls[0].wagering.multiplier, 20);
    assert.equal(calls[0].wagering.required, 1000);
    assert.ok(calls[0].wagering.deadline);
    assert.equal((await inTenant(NC, () => User.findById(u._id).lean())).balance, 0);
    assert.equal(await inTenant(NC, () => BonusWagering.countDocuments({})), 0, 'wagering is the module\'s');
    assert.equal(await inTenant(NC, () => Transaction.countDocuments({})), 0);

    const again = await call(promo._id);
    assert.equal(again.error?.code, 'ALREADY_CLAIMED');
    const dm = await call(welcome._id);
    assert.equal(dm.error?.status, 409);
    assert.equal(dm.error?.code, 'DEPOSIT_MATCH_UNAVAILABLE');
    assert.equal(calls.length, 1);
  });

  it('daily figures: custodial reward ledger kinds and noncustodial payouts reach bonusCost', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const at = new Date(`${day}T00:05:00.000Z`);
    const u = await player(CU, 0);
    const row = (type, amount) => ({ userId: u._id, type, amount, balanceBefore: 0, balanceAfter: 0, currency, status: 'completed', createdAt: at });
    await inTenant(CU, () => Transaction.create([
      row('bonus', 40), row('bonus_forfeit', -15), row('tournament_entry', -30), row('tournament_entry', -20),
      row('tournament_refund', 20), row('tournament_prize', 100),
    ]));
    const cu = await aggregateTenantDailyStat(CU, day, { currency, moduleSources: false });
    assert.equal(cu.bonusGranted, 40);
    assert.equal(cu.bonusForfeited, 15);
    assert.equal(cu.tournamentEntryFees, 50);
    assert.equal(cu.tournamentRefunds, 20);
    assert.equal(cu.tournamentPrizes, 100);
    assert.equal(cu.rewardPayouts, 0);
    // 40 + 100 − 15 − (50 − 20)
    assert.equal(cu.bonusCost, 95);

    const nc = await finishedWithWinner(NC, 300);
    await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: nc.t._id }, adminId: null }));
    hookFails = 1;
    const other = await finishedWithWinner(NC, 70); // stays failed: not a cost yet
    await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: other.t._id }, adminId: null }));
    const ncRow = await aggregateTenantDailyStat(NC, day, { currency, moduleSources: false });
    assert.equal(ncRow.tournamentPrizes, 300);
    assert.equal(ncRow.rewardPayouts, 300);
    assert.equal(ncRow.bonusCost, 300);
    // Tenant CU's figures did not change.
    const cuAgain = await runAsPlatform('rp-test', () => TenantDailyStat.findOne({ tenantId: CU, date: day }).lean());
    assert.equal(cuAgain.bonusCost, 95);
  });

  it('rewardFigures nets entry fees against prizes in exact cents', () => {
    const f = rewardFigures(
      [{ _id: 'bonus', total: 0.1 }, { _id: 'tournament_prize', total: 0.2 }, { _id: 'tournament_entry', total: 0.3 }, { _id: 'unrelated', total: 9 }],
      [{ _id: 'promotion_bonus', total: 0.05 }],
    );
    assert.deepEqual(f, {
      bonusGranted: 0.15, bonusForfeited: 0, tournamentPrizes: 0.2, tournamentEntryFees: 0.3, tournamentRefunds: 0,
      rewardPayouts: 0.05, bonusCost: 0.05,
    });
  });
  it('a forfeited NC promotion bonus is subtracted from bonusCost once, per tenant; custodial unchanged', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const u = await player(NC, 0);
    const promo = await inTenant(NC, () => Promotion.create({ title: 'Reload', type: 'reload', amount: 50, wageringMultiplier: 20, isActive: true }));
    const claimed = await new Promise((resolve) => {
      const req = { validated: { acceptedBonusTerms: true }, params: { id: String(promo._id) }, user: { id: String(u._id) }, tenant: { id: String(NC) } };
      inTenant(NC, () => claim(req, { json: (body) => resolve({ body }) }, (error) => resolve({ error })));
    });
    assert.equal(claimed.error, undefined, claimed.error?.message);
    const key = `promo_claim_${promo._id}_${u._id}`;
    const before = await aggregateTenantDailyStat(NC, day, { currency, moduleSources: false });
    assert.equal(before.bonusGranted, 50);
    assert.equal(before.bonusCost, 50);

    // Another tenant cannot forfeit it; an unknown key changes nothing.
    assert.deepEqual(await inTenant(CU, () => recordRewardPayoutForfeit({ idempotencyKey: key })), { recorded: false });
    assert.deepEqual(await inTenant(NC, () => recordRewardPayoutForfeit({ idempotencyKey: 'promo_claim_x' })), { recorded: false });
    await assert.rejects(inTenant(NC, () => recordRewardPayoutForfeit({})), { code: 'INVALID_FORFEIT' });

    assert.deepEqual(await inTenant(NC, () => recordRewardPayoutForfeit({ idempotencyKey: key })), { recorded: true, amount: 50 });
    assert.deepEqual(await inTenant(NC, () => recordRewardPayoutForfeit({ idempotencyKey: key })), { recorded: false }, 'idempotent');
    const after = await aggregateTenantDailyStat(NC, day, { currency, moduleSources: false });
    assert.equal(after.bonusGranted, 50);
    assert.equal(after.bonusForfeited, 50);
    assert.equal(after.bonusCost, 0);
    const again = await aggregateTenantDailyStat(NC, day, { currency, moduleSources: false });
    assert.equal(again.bonusCost, 0, 'a re-run is idempotent');

    // A tournament prize payout is never forfeitable.
    const nc = await finishedWithWinner(NC, 30);
    await inTenant(NC, () => settleTournament({ tournamentFilter: { _id: nc.t._id }, adminId: null }));
    assert.deepEqual(await inTenant(NC, () => recordRewardPayoutForfeit({ idempotencyKey: `tournament_prize_${nc.t._id}_${nc.u._id}` })), { recorded: false });

    // Custodial tenant: no payout rows, figures unchanged.
    const cu = await aggregateTenantDailyStat(CU, day, { currency, moduleSources: false });
    assert.equal(cu.bonusForfeited, 0);
    assert.equal(cu.bonusCost, 0);
  });

  it('module finance rows may report a negative bonusCost (forfeits above grants); other columns stay non-negative', () => {
    const range = { source: 'nc:rewards', from: '2026-01-01', to: '2026-01-01' };
    const [row] = normalizeModuleDailyRows([{ date: '2026-01-01', currency: 'tUSD', bonusCost: -12.5 }], range);
    assert.equal(row.bonusCost, -12.5);
    assert.throws(() => normalizeModuleDailyRows([{ date: '2026-01-01', currency: 'tUSD', providerFees: -1 }], range), /must not be negative/);
  });

  it('admin lists: a noncustodial tenant is told which tournaments and promotions its players cannot use', async () => {
    assert.equal(chargesEntryFee({ entryFee: 10 }), true);
    assert.equal(chargesEntryFee({ entryFee: 10, isDemo: true }), false);
    assert.equal(tournamentRestriction({ status: 'published', entryFee: 5 }), 'PAID_ENTRY_UNAVAILABLE');
    assert.equal(tournamentRestriction({ status: 'cancelled', entryFee: 5 }), null);
    assert.equal(promotionRestriction({ type: 'welcome' }), 'DEPOSIT_MATCH_UNAVAILABLE');
    assert.equal(promotionRestriction({ type: 'reload' }), null);
    assert.deepEqual(await rewardRestrictions([{ _id: 'a', title: 'x', type: 'welcome' }], promotionRestriction, { route: { mode: 'custodial' } }),
      { noncustodial: false, unavailable: [] });

    const paid = await tournament(NC, { title: 'Paid race', entryFee: 25 });
    await tournament(NC, { title: 'Free race' });
    await tournament(CU, { title: 'CU paid', entryFee: 25 });
    const welcome = await inTenant(NC, () => Promotion.create({ title: 'Welcome', type: 'welcome', amount: 100, isActive: true }));
    await inTenant(NC, () => Promotion.create({ title: 'Reload', type: 'reload', amount: 10, isActive: true }));
    await inTenant(CU, () => Promotion.create({ title: 'CU Welcome', type: 'welcome', amount: 100, isActive: true }));

    const call = (tenant, handler) => new Promise((resolve, reject) => {
      const req = { tenant: { id: String(tenant) }, query: {}, params: {} };
      inTenant(tenant, () => handler(req, { json: resolve }, reject));
    });
    const ncT = await call(NC, adminTournamentList);
    assert.deepEqual(ncT.rewards, { noncustodial: true, unavailable: [{ id: String(paid._id), title: 'Paid race', reason: 'PAID_ENTRY_UNAVAILABLE' }] });
    const ncP = await call(NC, listPromotions);
    assert.deepEqual(ncP.rewards, { noncustodial: true, unavailable: [{ id: String(welcome._id), title: 'Welcome', reason: 'DEPOSIT_MATCH_UNAVAILABLE' }] });
    assert.deepEqual((await call(CU, adminTournamentList)).rewards, { noncustodial: false, unavailable: [] });
    assert.deepEqual((await call(CU, listPromotions)).rewards, { noncustodial: false, unavailable: [] });
    // Nothing was changed.
    assert.equal((await inTenant(NC, () => Tournament.findById(paid._id).lean())).entryFee, 25);
    assert.equal((await inTenant(NC, () => Promotion.findById(welcome._id).lean())).type, 'welcome');
  });
});
