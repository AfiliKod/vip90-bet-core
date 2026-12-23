// Migration 0018 (`finance-002-module-currency-map-all-modes`): a single-operator install gets the module
// currency rows (`tUSD` / `USDC` → `USD`) multi mode seeds through 0012, through the same seeding function, so
// tournament scoring converts a product module's token rounds (the NC module's `tUSD`) in a `USD` tournament.
const savedEnv = {};
for (const key of ['TENANCY_MODE', 'TENANCY_ENFORCEMENT']) savedEnv[key] = process.env[key];
process.env.TENANCY_MODE = 'single';
delete process.env.TENANCY_ENFORCEMENT;

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { default: Setting } = await import('../src/models/Setting.js');
const { default: ModuleCasinoRound } = await import('../src/models/ModuleCasinoRound.js');
const { recordModuleCasinoRound } = await import('../src/services/tournaments/moduleRounds.js');
const { computeScores } = await import('../src/services/tournaments/scoring.js');
const { MODULE_CURRENCY_KEY_PREFIX, loadModuleCurrencyMap } = await import('../src/services/moduleCurrencyMap.js');
const { default: migration } = await import('../migrations/0018_finance_module_currency_map_all_modes.js');
const { default: multiOnly } = await import('../migrations/0012_finance_module_currency_map.js');

const TEST_DB = 'mongodb://127.0.0.1:27017/vip90_test_module_currency_single';
const KEY_RE = { $regex: `^${MODULE_CURRENCY_KEY_PREFIX.replace(/\./g, '\\.')}` };
const T0 = new Date('2026-12-20T10:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await Setting.init();
  await ModuleCasinoRound.init();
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
  await Setting.deleteMany({ key: KEY_RE });
  await ModuleCasinoRound.deleteMany({});
});

describe('migration 0018: module currency rows in single mode', () => {
  test('0012 still defers in single mode; 0018 seeds tUSD and USDC → USD there, idempotently', async () => {
    assert.deepEqual(await multiOnly.up(), { deferred: true });
    assert.deepEqual(await migration.up(), { seeded: ['tUSD', 'USDC'] });
    assert.deepEqual(await migration.up(), { seeded: [] }, 'a second run inserts nothing');
    const rows = await Setting.find({ key: KEY_RE }).sort({ key: 1 }).lean();
    assert.deepEqual(rows.map((r) => [r.scope, r.tenantId, r.key, JSON.parse(r.value)]), [
      ['platform', null, 'finance.moduleCurrency.USDC', { currency: 'USD', rate: 1 }],
      ['platform', null, 'finance.moduleCurrency.tUSD', { currency: 'USD', rate: 1 }],
    ]);
    const { mappings, invalid } = await loadModuleCurrencyMap();
    assert.deepEqual(mappings.get('tUSD'), { currency: 'USD', rate: 1 });
    assert.equal(invalid.size, 0);
  });

  test('an existing (operator-edited) row is never changed; a later switch to multi mode inserts nothing', async () => {
    await Setting.create({
      scope: 'platform', tenantId: null, brandId: null, key: `${MODULE_CURRENCY_KEY_PREFIX}tUSD`,
      value: JSON.stringify({ currency: 'USD', rate: 0.5 }),
    });
    assert.deepEqual(await migration.up(), { seeded: ['USDC'] });
    const tusd = await Setting.findOne({ key: `${MODULE_CURRENCY_KEY_PREFIX}tUSD` }).lean();
    assert.deepEqual(JSON.parse(tusd.value), { currency: 'USD', rate: 0.5 });
    process.env.TENANCY_MODE = 'multi';
    try {
      assert.deepEqual(await multiOnly.up(), { seeded: [] }, '0012 applied after the switch finds every row');
    } finally {
      process.env.TENANCY_MODE = 'single';
    }
  });

  test('tournament scoring converts tUSD module rounds in a USD tournament once the row is seeded', async () => {
    const player = new mongoose.Types.ObjectId();
    await recordModuleCasinoRound({ module: 'nc', roundId: '0xs:1', userId: player, gameId: 'crash', stake: 3, win: 0, currency: 'tUSD', settledAt: at(5) });
    const t = { startsAt: T0, endsAt: at(60), currency: 'USD', minBet: 0, minOdds: 1, scope: 'casino', scoring: 'wager' };
    const entries = [{ userId: player, joinedAt: at(-30) }];
    const score = async () => (await computeScores(t, entries, { now: at(90) })).get(String(player));
    assert.equal(await score(), 0, 'unmapped tUSD does not count in a USD tournament');
    await migration.up();
    assert.equal(await score(), 3);
  });
});
