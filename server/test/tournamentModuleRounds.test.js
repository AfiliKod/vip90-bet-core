// Tournament scoring from product module rounds (O-3: tournaments are on for noncustodial operators).
//
// A module whose rounds never reach `CasinoRound` reports each settled round through
// `recordModuleCasinoRound`; `computeScores` counts it like a casino round of the same player, inside
// the same window, currency and `minBet` rules. Multi mode, enforce: every write and read runs in a
// tenant context, so a round reported for one tenant never scores in another tenant's tournament.
const savedEnv = {};
for (const key of ['TENANCY_MODE', 'TENANCY_ENFORCEMENT']) savedEnv[key] = process.env[key];
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { default: ModuleCasinoRound } = await import('../src/models/ModuleCasinoRound.js');
const { default: CasinoRound } = await import('../src/models/CasinoRound.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: RewardPayout } = await import('../src/models/RewardPayout.js');
const { runWithTenant, runAsPlatform } = await import('../src/tenancy/context.js');
const { recordModuleCasinoRound } = await import('../src/services/tournaments/moduleRounds.js');
const { computeScores } = await import('../src/services/tournaments/scoring.js');
const { seedModuleCurrencyMappings, MODULE_CURRENCY_KEY_PREFIX } = await import('../src/services/moduleCurrencyMap.js');
const { default: moduleRoundIndexesMigration } = await import('../migrations/0017_tenancy_compound_indexes_module_rounds.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_tournament_module_rounds';

const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const T0 = new Date('2026-12-20T10:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);
const p1 = new mongoose.Types.ObjectId();
const p2 = new mongoose.Types.ObjectId();
const tournament = { startsAt: T0, endsAt: at(60), currency: 'USD', minBet: 0, minOdds: 1, scope: 'casino', scoring: 'wager' };
const entries = [{ userId: p1, joinedAt: at(-30) }, { userId: p2, joinedAt: at(20) }];

const report = (tenant, roundId, userId, min, { stake = 0, win = 0, currency = 'USD', module = 'nc' } = {}) => runWithTenant(
  tenant, () => recordModuleCasinoRound({ module, roundId, userId, gameId: 'crash', stake, win, currency, settledAt: at(min) }),
);
const scores = (tenant, t, list = entries) => runWithTenant(tenant, () => computeScores(t, list, { now: at(90) }));

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  // The tenant unique index (built by the migration on an install) is what refuses a concurrent duplicate.
  await moduleRoundIndexesMigration.up();
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(async () => {
  await runAsPlatform('test: reset module rounds', async () => {
    await ModuleCasinoRound.deleteMany({});
    await CasinoRound.deleteMany({});
    await Setting.deleteMany({ key: { $regex: `^${MODULE_CURRENCY_KEY_PREFIX.replace(/\./g, '\\.')}` } });
  });
});

describe('recordModuleCasinoRound', () => {
  test('records a settled round once; a replayed round writes nothing', async () => {
    assert.deepEqual(await report(T1, 's1:1', p1, 5, { stake: 10, win: 25 }), { recorded: true });
    assert.deepEqual(await report(T1, 's1:1', p1, 5, { stake: 10, win: 25 }), { recorded: false });
    // Even with other amounts: the first report of a round id is the one that stays.
    assert.deepEqual(await report(T1, 's1:1', p1, 6, { stake: 999 }), { recorded: false });
    const rows = await runWithTenant(T1, () => ModuleCasinoRound.find({}).lean());
    assert.equal(rows.length, 1);
    assert.equal(rows[0].stake, 10);
    assert.equal(rows[0].win, 25);
    assert.equal(String(rows[0].tenantId), String(T1));
  });

  test('concurrent reports of one round leave one row', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => report(T1, 's2:7', p1, 5, { stake: 3 })));
    assert.equal(results.filter((r) => r.recorded).length, 1);
    assert.equal(await runWithTenant(T1, () => ModuleCasinoRound.countDocuments({ roundId: 's2:7' })), 1);
  });

  test('the same round id at another tenant or from another module is its own round', async () => {
    assert.equal((await report(T1, 's3:1', p1, 5, { stake: 1 })).recorded, true);
    assert.equal((await report(T2, 's3:1', p1, 5, { stake: 1 })).recorded, true);
    assert.equal((await report(T1, 's3:1', p1, 5, { stake: 1, module: 'other' })).recorded, true);
  });

  test('refuses a malformed round (400 INVALID_MODULE_ROUND)', async () => {
    const good = { module: 'nc', roundId: 'r', userId: p1, stake: 1, win: 0, currency: 'USD' };
    for (const bad of [
      { module: 'NC' }, { roundId: '' }, { roundId: 'x'.repeat(201) }, { userId: 'nope' }, { stake: -1 },
      { stake: 'abc' }, { win: Number.NaN }, { currency: 'not a code!' }, { settledAt: 'never' },
    ]) {
      await assert.rejects(
        runWithTenant(T1, () => recordModuleCasinoRound({ ...good, ...bad })),
        (e) => e.status === 400 && e.code === 'INVALID_MODULE_ROUND',
        JSON.stringify(bad),
      );
    }
  });

  test('needs a tenant context in enforce mode', async () => {
    await assert.rejects(recordModuleCasinoRound({ module: 'nc', roundId: 'r', userId: p1, stake: 1, currency: 'USD' }));
  });
});

describe('computeScores with module rounds', () => {
  test('a module player scores from settled rounds in the window, after the join', async () => {
    await report(T1, 'a:1', p1, -5, { stake: 100 });          // before the tournament
    await report(T1, 'a:2', p1, 5, { stake: 10, win: 30 });
    await report(T1, 'a:3', p1, 8, { stake: 2 });
    await report(T1, 'a:4', p1, 70, { stake: 500, win: 900 }); // after the end
    await report(T1, 'b:1', p2, 10, { stake: 99 });           // before p2 joined
    await report(T1, 'b:2', p2, 25, { stake: 5, win: 4 });
    const wager = await scores(T1, tournament);
    assert.equal(wager.get(String(p1)), 12);
    assert.equal(wager.get(String(p2)), 5);
    const wins = await scores(T1, { ...tournament, scoring: 'wins' });
    assert.equal(wins.get(String(p1)), 30);
    assert.equal(wins.get(String(p2)), 4);
    const all = await scores(T1, { ...tournament, scope: 'all' });
    assert.equal(all.get(String(p1)), 12, 'scope all counts casino play');
  });

  test('a replayed round does not score twice', async () => {
    for (let i = 0; i < 3; i += 1) await report(T1, 'r:1', p1, 5, { stake: 10, win: 7 });
    assert.equal((await scores(T1, tournament)).get(String(p1)), 10);
    assert.equal((await scores(T1, { ...tournament, scoring: 'wins' })).get(String(p1)), 7);
  });

  test('minBet applies to module stakes like casino stakes; sports scope and odds scoring ignore them', async () => {
    await report(T1, 'm:1', p1, 5, { stake: 4, win: 20 });
    await report(T1, 'm:2', p1, 6, { stake: 6 });
    assert.equal((await scores(T1, { ...tournament, minBet: 5 })).get(String(p1)), 6);
    assert.equal((await scores(T1, { ...tournament, scope: 'sports' })).get(String(p1)), 0);
    assert.equal((await scores(T1, { ...tournament, scoring: 'odds', scope: 'all' })).get(String(p1)), 0);
  });

  test('currency: the tournament currency counts as is, a mapped module currency at its rate, an unmapped one never', async () => {
    await report(T1, 'c:1', p1, 5, { stake: 10, currency: 'USD' });
    await report(T1, 'c:2', p1, 6, { stake: 20, currency: 'tUSD' });
    await report(T1, 'c:3', p1, 7, { stake: 40, currency: 'ZZZ' });
    assert.equal((await scores(T1, tournament)).get(String(p1)), 10, 'tUSD is not mapped yet');
    await runAsPlatform('test: map tUSD', () => seedModuleCurrencyMappings({ tUSD: { currency: 'USD', rate: 0.5 } }));
    assert.equal((await scores(T1, tournament)).get(String(p1)), 20, '10 USD + 20 tUSD × 0.5');
    // minBet is in the tournament currency: 20 tUSD is 10 USD.
    assert.equal((await scores(T1, { ...tournament, minBet: 11 })).get(String(p1)), 0);
    assert.equal((await scores(T1, { ...tournament, minBet: 10 })).get(String(p1)), 20);
    // A tournament in another currency counts neither.
    assert.equal((await scores(T1, { ...tournament, currency: 'EUR' })).get(String(p1)), 0);
  });

  test('tenant isolation: a round reported at another tenant never scores here', async () => {
    await report(T1, 'i:1', p1, 5, { stake: 10 });
    await report(T2, 'i:2', p1, 5, { stake: 500 }); // the same user id stamped for T2
    await report(T2, 'i:3', p2, 30, { stake: 7 });
    const t1 = await scores(T1, tournament);
    assert.equal(t1.get(String(p1)), 10);
    assert.equal(t1.get(String(p2)), 0);
    const t2 = await scores(T2, tournament);
    assert.equal(t2.get(String(p1)), 500);
    assert.equal(t2.get(String(p2)), 7);
  });

  test('custodial scoring is unchanged; module rounds add to it', async () => {
    const casino = (userId, min, bet, payout = 0) => ({
      userId, gameId: 'slot', provider: 'igames', bet, payout, net: payout - bet,
      balanceBefore: 0, balanceAfter: 0, currency: 'USD', createdAt: at(min),
    });
    await runWithTenant(T1, () => CasinoRound.create([casino(p1, 5, 10), casino(p1, 6, 0, 50), casino(p2, 30, 3)]));
    const before = await scores(T1, tournament);
    assert.equal(before.get(String(p1)), 10);
    assert.equal(before.get(String(p2)), 3);
    assert.equal(await runWithTenant(T1, () => ModuleCasinoRound.countDocuments({})), 0, 'no module rounds: casino scoring alone');
    await report(T1, 'x:1', p1, 7, { stake: 5, win: 8 });
    const after = await scores(T1, tournament);
    assert.equal(after.get(String(p1)), 15);
    assert.equal(after.get(String(p2)), 3);
    assert.equal((await scores(T1, { ...tournament, scoring: 'wins' })).get(String(p1)), 58);
  });
});

describe('0017', () => {
  test('builds the tenant compound indexes of ModuleCasinoRound and RewardPayout, idempotently', async () => {
    for (let run = 0; run < 2; run += 1) await moduleRoundIndexesMigration.up();
    const names = (await ModuleCasinoRound.collection.listIndexes().toArray()).map((i) => i.name);
    for (const name of ['tenant_module_roundId_uniq', 'tenant_userId_settledAt']) assert.ok(names.includes(name), name);
    const payoutIndexes = (await RewardPayout.collection.listIndexes().toArray()).map((i) => i.name);
    assert.ok(payoutIndexes.includes('tenant_idempotencyKey_uniq'));
  });
});
