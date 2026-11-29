/**
 * Module finance sources in tenant daily stats: the manifest `financeSources` hook, its validation,
 * entitlement filtering, separate idempotent storage and unchanged custodial totals.
 */
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import CasinoRound from '../src/models/CasinoRound.js';
import Transaction from '../src/models/Transaction.js';
import TenantDailyStat from '../src/models/TenantDailyStat.js';
import TenantModuleDailyStat from '../src/models/TenantModuleDailyStat.js';
import { getCurrentTenantId, runWithTenant } from '../src/tenancy/context.js';
import { createExtensionRegistry, MAX_FINANCE_LOOKBACK_DAYS } from '../src/extensions/registry.js';
import {
  aggregateModuleDailyStats,
  aggregateTenantDailyStat,
  getPartnerDailyMetrics,
  getTenantModuleDailyStats,
  normalizeModuleDailyRows,
} from '../src/services/tenantDailyStat.js';

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_t72_module_daily_stat';
const DAY = '2026-11-20';
const ENTITLED = new mongoose.Types.ObjectId();
const PLAIN = new mongoose.Types.ObjectId();
const tenants = new Map([
  [String(ENTITLED), { _id: ENTITLED, key: 'entitled', entitlements: { modules: ['fake'] } }],
  [String(PLAIN), { _id: PLAIN, key: 'plain', entitlements: { modules: [] } }],
]);
const savedMode = process.env.TENANCY_MODE;
let botId;

/** Strip volatile fields so two custodial rows can be compared. */
const figures = ({ _id, __v, createdAt, updatedAt, computedAt, providerFeesByProvider, ...rest }) => rest;
const moduleRows = async (filter = {}) => (await TenantModuleDailyStat.find(filter).sort({ tenantId: 1, source: 1, date: 1, currency: 1 }).lean())
  .map(({ _id, __v, createdAt, updatedAt, computedAt, ...rest }) => ({ ...rest, tenantId: String(rest.tenantId) }));

function registryWith(...manifests) {
  const lookups = [];
  const registry = createExtensionRegistry({
    findTenant: async (id) => { lookups.push(id); return tenants.get(String(id)) ?? null; },
  });
  for (const manifest of manifests) registry.register(manifest);
  return { registry, lookups };
}

function fakeSource(rowsFor, { key = 'rounds', lookbackDays } = {}) {
  const calls = [];
  return {
    calls,
    source: {
      key,
      ...(lookbackDays === undefined ? {} : { lookbackDays }),
      dailyStats: async (tenantId, range) => {
        calls.push({ tenantId, range, context: String(getCurrentTenantId()) });
        return rowsFor(tenantId, range);
      },
    },
  };
}

before(async () => {
  process.env.TENANCY_MODE = 'multi';
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await Promise.all([User.createIndexes(), CasinoRound.createIndexes(), Transaction.createIndexes(),
    TenantDailyStat.createIndexes(), TenantModuleDailyStat.createIndexes()]);

  for (const tenantId of [ENTITLED, PLAIN]) {
    const player = await runWithTenant(tenantId, () => User.create({
      username: `p_${tenantId}`, email: `p_${tenantId}@t72.test`, password: 'test-password', createdAt: new Date(`${DAY}T01:00:00Z`),
    }));
    await runWithTenant(tenantId, () => CasinoRound.create({
      userId: player._id, gameId: 'g', bet: 40, payout: 15, net: -25, balanceBefore: 100, balanceAfter: 75,
      currency: 'TRY', createdAt: new Date(`${DAY}T06:00:00Z`),
    }));
    await runWithTenant(tenantId, () => Transaction.create({
      userId: player._id, type: 'deposit', amount: 100, balanceBefore: 0, balanceAfter: 100, status: 'completed',
      currency: 'TRY', createdAt: new Date(`${DAY}T05:00:00Z`),
    }));
  }
  const bot = await runWithTenant(ENTITLED, () => User.create({
    username: 'bot_t72', email: 'bot_t72@t72.test', password: 'test-password', isBot: true,
  }));
  botId = String(bot._id);
});

after(async () => {
  if (savedMode === undefined) delete process.env.TENANCY_MODE; else process.env.TENANCY_MODE = savedMode;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await TenantDailyStat.deleteMany({});
  await TenantModuleDailyStat.deleteMany({});
});

describe('financeSources manifest hook', () => {
  const valid = { key: 'rounds', dailyStats: async () => [] };

  test('registration validates the entries', () => {
    const cases = [
      ['not an array', {}],
      ['bad key', [{ ...valid, key: 'Bad Key' }]],
      ['duplicate key', [valid, valid]],
      ['no dailyStats', [{ key: 'x' }]],
      ['negative lookback', [{ ...valid, lookbackDays: -1 }]],
      ['fractional lookback', [{ ...valid, lookbackDays: 1.5 }]],
      ['too long lookback', [{ ...valid, lookbackDays: MAX_FINANCE_LOOKBACK_DAYS + 1 }]],
      ['null entry', [null]],
    ];
    for (const [label, financeSources] of cases) {
      const registry = createExtensionRegistry();
      assert.throws(() => registry.register({ key: 'fake', financeSources }), /Invalid financeSources for extension fake/, label);
      assert.deepEqual(registry.keys(), [], `${label}: not registered`);
    }
    const registry = createExtensionRegistry();
    registry.register({ key: 'fake', financeSources: [valid, { key: 'fees', dailyStats: () => [], lookbackDays: 2 }] });
    assert.deepEqual(registry.keys(), ['fake']);
  });

  test('only entitled tenants get sources, and no source means no tenant lookup', async () => {
    const { source } = fakeSource(() => [], { lookbackDays: 2 });
    const { registry, lookups } = registryWith({ key: 'fake', financeSources: [source] });
    const forEntitled = await registry.financeSources(ENTITLED);
    assert.deepEqual(forEntitled.map(({ module, key, source: id, lookbackDays }) => ({ module, key, source: id, lookbackDays })),
      [{ module: 'fake', key: 'rounds', source: 'fake:rounds', lookbackDays: 2 }]);
    assert.deepEqual(await registry.financeSources(PLAIN), []);
    assert.deepEqual(await registry.financeSources(tenants.get(String(PLAIN))), []);
    assert.deepEqual(await registry.financeSources(new mongoose.Types.ObjectId()), [], 'unknown tenant');
    assert.equal(lookups.length, 3, 'a lean tenant needs no lookup');

    const empty = registryWith({ key: 'fake' });
    assert.deepEqual(await empty.registry.financeSources(ENTITLED), []);
    assert.equal(empty.lookups.length, 0);
  });
});

describe('aggregation', () => {
  test('no module: custodial stats are identical and nothing else is written', async () => {
    const baseline = figures((await aggregateTenantDailyStat(ENTITLED, DAY, { moduleSources: false })).toObject());
    await TenantDailyStat.deleteMany({});
    const { registry, lookups } = registryWith();
    const stat = await aggregateTenantDailyStat(ENTITLED, DAY, { registry });
    assert.deepEqual(figures(stat.toObject()), baseline);
    assert.equal(baseline.casinoGgr, 25);
    assert.equal(baseline.casinoTurnover, 40);
    assert.equal(await TenantModuleDailyStat.countDocuments(), 0);
    assert.equal(lookups.length, 0);
  });

  test('a module source lands in its own rows; the custodial row and its consumers are unchanged; re-runs are idempotent', async () => {
    const baseline = figures((await aggregateTenantDailyStat(ENTITLED, DAY, { moduleSources: false })).toObject());
    const fake = fakeSource((tenantId, range) => [
      { date: range.to, currency: 'TOK', casinoTurnover: 12.5, casinoGgr: -2.25, rounds: 3, activePlayers: 2, feeRevenue: 0.4, feeRevenueCount: 1 },
      { date: range.from, currency: 'TOK', casinoTurnover: 1, casinoGgr: 1, rounds: 1, activePlayers: 1 },
    ], { lookbackDays: 2 });
    const { registry } = registryWith({ key: 'fake', financeSources: [fake.source] });

    const stat = await aggregateTenantDailyStat(ENTITLED, DAY, { registry });
    assert.deepEqual(figures(stat.toObject()), baseline, 'custodial row unchanged');
    assert.equal(fake.calls.length, 1);
    const [{ tenantId, range, context }] = fake.calls;
    assert.equal(tenantId, String(ENTITLED));
    assert.equal(context, String(ENTITLED), 'source runs in the tenant context');
    assert.equal(range.from, '2026-11-18');
    assert.equal(range.to, DAY);
    assert.equal(range.start.toISOString(), '2026-11-18T00:00:00.000Z');
    assert.equal(range.end.toISOString(), '2026-11-21T00:00:00.000Z');
    assert.deepEqual(range.excludedUserIds, [botId]);

    const first = await moduleRows();
    assert.equal(first.length, 2);
    assert.deepEqual(first[1], {
      tenantId: String(ENTITLED), source: 'fake:rounds', product: 'fake', date: DAY, currency: 'TOK',
      casinoTurnover: 12.5, casinoGgr: -2.25, sportsTurnover: 0, sportsGgrRealized: 0, bonusCost: 0, providerFees: 0,
      feeRevenue: 0.4, feeRevenueCount: 1, rounds: 3, activePlayers: 2,
    });

    // Re-run (and a second currency run of the custodial aggregator): same rows, nothing added.
    await aggregateTenantDailyStat(ENTITLED, DAY, { registry });
    await aggregateTenantDailyStat(ENTITLED, DAY, { registry, currency: 'USD' });
    assert.deepEqual(await moduleRows(), first);
    assert.equal(await TenantDailyStat.countDocuments({ tenantId: ENTITLED, currency: 'TRY' }), 1);
    assert.deepEqual(figures((await TenantDailyStat.findOne({ tenantId: ENTITLED, currency: 'TRY' })).toObject()), baseline);

    // The custodial collection is unchanged; an unmapped module currency never reaches a finance reader.
    const stored = await TenantDailyStat.find({ tenantId: ENTITLED, date: DAY, currency: 'TRY' }).lean();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].casinoGgr, 25);
    assert.equal(stored[0].casinoTurnover, 40);
    const partner = await getPartnerDailyMetrics({ tenantId: ENTITLED, from: '2026-11-18', to: DAY });
    assert.deepEqual(partner.map(r => [r.date, r.currency, r.casinoGgr, r.casinoTurnover]).sort(),
      [[DAY, 'TRY', 25, 40], [DAY, 'USD', 0, 0]], 'partner view: the unmapped module currency (TOK) is excluded');
  });

  test('a recomputation replaces the range: changed rows update, rows no longer reported are deleted', async () => {
    let rows = [
      { date: '2026-11-19', currency: 'TOK', casinoGgr: 5, rounds: 1 },
      { date: DAY, currency: 'TOK', casinoGgr: 7, rounds: 2 },
    ];
    const fake = fakeSource(() => rows, { lookbackDays: 1 });
    const { registry } = registryWith({ key: 'fake', financeSources: [fake.source] });
    // A row outside the recomputed range is kept.
    await TenantModuleDailyStat.create({ tenantId: ENTITLED, source: 'fake:rounds', product: 'fake', date: '2026-11-10', currency: 'TOK', casinoGgr: 99 });

    await aggregateModuleDailyStats(ENTITLED, DAY, { registry });
    rows = [{ date: DAY, currency: 'TOK', casinoGgr: 4, rounds: 2 }];
    await aggregateModuleDailyStats(ENTITLED, DAY, { registry });
    assert.deepEqual((await moduleRows()).map(r => [r.date, r.casinoGgr]), [['2026-11-10', 99], [DAY, 4]]);

    rows = [];
    await aggregateModuleDailyStats(ENTITLED, DAY, { registry });
    assert.deepEqual((await moduleRows()).map(r => r.date), ['2026-11-10']);
  });

  test('entitlement is respected: a tenant without the module is never asked', async () => {
    const fake = fakeSource((tenantId) => [{ date: DAY, currency: 'TOK', casinoGgr: tenantId === String(PLAIN) ? 1000 : 1, rounds: 1 }]);
    const { registry } = registryWith({ key: 'fake', financeSources: [fake.source] });
    await aggregateTenantDailyStat(PLAIN, DAY, { registry });
    await aggregateTenantDailyStat(ENTITLED, DAY, { registry });
    assert.deepEqual(fake.calls.map(c => c.tenantId), [String(ENTITLED)]);
    assert.equal(await TenantModuleDailyStat.countDocuments({ tenantId: PLAIN }), 0);
    assert.equal(await TenantModuleDailyStat.countDocuments({ tenantId: ENTITLED }), 1);
    assert.equal((await getTenantModuleDailyStats({ tenantId: ENTITLED, from: DAY, to: DAY }))[0].casinoGgr, 1);
  });

  test('an invalid source result writes nothing for that source, other sources still run, the custodial row is written', async () => {
    const broken = fakeSource(() => [{ date: DAY, currency: 'TOK', casinoGgr: 1 }, { date: DAY, currency: 'TOK', casinoGgr: 2 }], { key: 'broken' });
    const good = fakeSource(() => [{ date: DAY, currency: 'TOK', casinoGgr: 3 }], { key: 'good' });
    const { registry } = registryWith({ key: 'fake', financeSources: [broken.source, good.source] });
    await assert.rejects(aggregateTenantDailyStat(ENTITLED, DAY, { registry }), (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors.map(e => e.source), ['fake:broken']);
      assert.match(error.errors[0].message, /duplicate row/);
      return true;
    });
    assert.deepEqual((await moduleRows()).map(r => r.source), ['fake:good']);
    assert.equal(await TenantDailyStat.countDocuments({ tenantId: ENTITLED }), 1);
  });

  test('row validation refuses unknown fields, out-of-range days and invalid numbers', () => {
    const ctx = { source: 'fake:x', from: '2026-11-18', to: DAY };
    const bad = [
      [{ date: DAY, currency: 'TOK', ggr: 1 }, /unknown field ggr/],
      [{ date: '2026-11-17', currency: 'TOK' }, /outside/],
      [{ date: '2026-11-21', currency: 'TOK' }, /outside/],
      [{ date: '2026-02-30', currency: 'TOK' }, /invalid date/],
      [{ date: DAY, currency: '' }, /invalid currency/],
      [{ date: DAY, currency: 'TOK', casinoTurnover: -1 }, /must not be negative/],
      [{ date: DAY, currency: 'TOK', feeRevenue: Number.NaN }, /finite/],
      [{ date: DAY, currency: 'TOK', casinoGgr: '5' }, /finite/],
      [{ date: DAY, currency: 'TOK', rounds: 1.5 }, /non-negative integer/],
      [{ date: DAY, currency: 'TOK', activePlayers: -1 }, /non-negative integer/],
    ];
    for (const [row, pattern] of bad) assert.throws(() => normalizeModuleDailyRows([row], ctx), pattern, JSON.stringify(row));
    assert.throws(() => normalizeModuleDailyRows(null, ctx), /array/);
    const [ok] = normalizeModuleDailyRows([{ date: DAY, currency: 'TOK', casinoGgr: -3 }], ctx);
    assert.equal(ok.casinoGgr, -3);
    assert.equal(ok.rounds, 0);
  });
});
