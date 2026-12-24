/**
 * T7.3: NGR, revenue share, billing, partner statements/metrics and platform reports include product
 * module figures through one merge (services/financeDailyRows.js); `feeRevenue` stays outside GGR;
 * module currencies map through the platform table or are excluded with a warning; custodial-only
 * tenants keep byte-identical outputs (M5); the daily aggregation job is idempotent.
 */
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.TENANCY_MODE = 'multi';

const { default: TenantDailyStat } = await import('../src/models/TenantDailyStat.js');
const { default: TenantModuleDailyStat } = await import('../src/models/TenantModuleDailyStat.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Partner } = await import('../src/models/Partner.js');
const { default: PartnerOperatorLink } = await import('../src/models/PartnerOperatorLink.js');
const { default: PartnerStatement } = await import('../src/models/PartnerStatement.js');
const { default: StatementLine } = await import('../src/models/StatementLine.js');
const { default: StaffAccount } = await import('../src/models/StaffAccount.js');
const { default: NgrDefinition } = await import('../src/models/NgrDefinition.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: User } = await import('../src/models/User.js');
const { default: CasinoRound } = await import('../src/models/CasinoRound.js');
const {
  mergeFinanceDailyRows, loadFinanceDailyRows, UNMAPPED_MODULE_CURRENCY,
} = await import('../src/services/financeDailyRows.js');
const { loadModuleCurrencyMap, seedModuleCurrencyMappings, MODULE_CURRENCY_KEY_PREFIX } = await import('../src/services/moduleCurrencyMap.js');
const { generatePartnerStatements } = await import('../src/platform/services/billingService.js');
const { calculateCommissionForPeriod } = await import('../src/platform/services/commissionCalculator.js');
const { getCrossTenantPerformanceReport, getSportsbookOddsReport } = await import('../src/platform/services/platformReportsService.js');
const { getPortfolioMetrics, getTenantMetrics } = await import('../src/platform/services/partnerMetricsService.js');
const { aggregateTenantDailyStat, getPartnerDailyMetrics } = await import('../src/services/tenantDailyStat.js');
const { createExtensionRegistry } = await import('../src/extensions/registry.js');
const { runWithTenant } = await import('../src/tenancy/context.js');
const { default: migration, SEED_MODULE_CURRENCY_MAPPINGS } = await import('../migrations/0012_finance_module_currency_map.js');
const {
  runTenantDailyStatsJobOnce, daysToAggregate, msUntilNextRun, startTenantDailyStatsJob,
} = await import('../src/jobs/tenantDailyStats.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_t73_finance_rows';
const MAP = {
  coreCodes: new Set(['TRY', 'USD', 'EUR']),
  mappings: new Map([['tUSD', { currency: 'USD', rate: 1 }], ['USDC', { currency: 'USD', rate: 1 }], ['HALF', { currency: 'EUR', rate: 0.5 }]]),
  invalid: new Map([['BAD', 'currency XXX is not a CORE currency']]),
};
const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const custodialRow = (over = {}) => ({
  _id: new mongoose.Types.ObjectId(), tenantId: T1, brandId: null, date: '2026-11-05', currency: 'USD',
  casinoTurnover: 1000.1, casinoGgr: 100.2, sportsTurnover: 50, sportsGgrRealized: 5, bonusCost: 10,
  chargebacks: 0, chargebackCount: 0, providerFees: 1, providerFeesByProvider: {}, deposits: 300, withdrawals: 20,
  activePlayers: 7, newPlayers: 1, depositors: 2, ftd: 1, ...over,
});
const moduleRow = (over = {}) => ({
  tenantId: T1, source: 'mod:rounds', product: 'mod', date: '2026-11-05', currency: 'tUSD',
  casinoTurnover: 200.123456, casinoGgr: 20.004, sportsTurnover: 0, sportsGgrRealized: 0, bonusCost: 0, providerFees: 0,
  feeRevenue: 3.5, feeRevenueCount: 2, rounds: 9, activePlayers: 3, ...over,
});

before(async () => {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await Promise.all([TenantDailyStat, TenantModuleDailyStat, Tenant, Partner, PartnerOperatorLink, PartnerStatement,
    StatementLine, StaffAccount, NgrDefinition, User, CasinoRound].map((model) => model.createIndexes()));
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

describe('mergeFinanceDailyRows (pure)', () => {
  test('custodial only: the same row objects in the same order, no warnings', () => {
    const custodial = [custodialRow(), custodialRow({ tenantId: T2, currency: 'TRY' })];
    const { rows, warnings } = mergeFinanceDailyRows({ custodial, moduleRows: [], currencyMap: MAP });
    assert.equal(rows.length, 2);
    assert.equal(rows[0], custodial[0]);
    assert.equal(rows[1], custodial[1]);
    assert.deepEqual(warnings, []);
  });

  test('module only: a row with zero custodial columns in the mapped currency', () => {
    const { rows, warnings } = mergeFinanceDailyRows({ custodial: [], moduleRows: [moduleRow()], currencyMap: MAP });
    assert.deepEqual(warnings, []);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.currency, 'USD');
    assert.equal(row.casinoTurnover, 200.12);
    assert.equal(row.casinoGgr, 20);
    assert.equal(row.deposits, 0);
    assert.equal(row.activePlayers, 3);
    assert.equal(row.feeRevenue, 3.5);
    assert.equal(row.feeRevenueCount, 2);
    assert.deepEqual(row.moduleFigures.sources, ['mod:rounds']);
    assert.equal(row.moduleFigures.rounds, 9);
  });

  test('both: NGR columns add once, feeRevenue stays its own column, custodial-only columns unchanged', () => {
    const custodial = [custodialRow()];
    const { rows } = mergeFinanceDailyRows({
      custodial,
      moduleRows: [moduleRow(), moduleRow({ source: 'mod:other', currency: 'USDC', casinoGgr: 1, casinoTurnover: 2, bonusCost: 0.5, feeRevenue: 0, feeRevenueCount: 0, activePlayers: 1 })],
      currencyMap: MAP,
    });
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.notEqual(row, custodial[0], 'the input row is not mutated');
    assert.equal(custodial[0].casinoGgr, 100.2);
    assert.equal(row.casinoGgr, 121.2, '100.20 + 20.00 + 1');
    assert.equal(row.casinoTurnover, 1202.22, '1000.10 + 200.12 + 2');
    assert.equal(row.bonusCost, 10.5);
    assert.equal(row.sportsGgrRealized, 5);
    assert.equal(row.deposits, 300);
    assert.equal(row.activePlayers, 11);
    assert.equal(row.feeRevenue, 3.5);
    assert.equal(row.feeRevenueCount, 2);
    assert.deepEqual(row.moduleFigures.sources, ['mod:other', 'mod:rounds']);
    assert.equal(row.moduleFigures.casinoGgr, 21);
  });

  test('a CORE currency is used as is; a rate converts; a branded custodial row is never merged into', () => {
    const branded = custodialRow({ brandId: new mongoose.Types.ObjectId(), currency: 'EUR' });
    const { rows } = mergeFinanceDailyRows({
      custodial: [branded],
      moduleRows: [moduleRow({ currency: 'EUR', casinoGgr: 4, feeRevenue: 0 }), moduleRow({ source: 'mod:x', currency: 'HALF', casinoGgr: 10, feeRevenue: 1 })],
      currencyMap: MAP,
    });
    assert.equal(rows[0], branded);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].currency, 'EUR');
    assert.equal(rows[1].brandId, null);
    assert.equal(rows[1].casinoGgr, 9, '4 + 10 × 0.5');
    assert.equal(rows[1].feeRevenue, 0.5);
  });

  test('an unmapped or invalidly mapped currency is excluded from every figure and reported', () => {
    const custodial = [custodialRow()];
    const { rows, warnings } = mergeFinanceDailyRows({
      custodial,
      moduleRows: [
        moduleRow({ currency: 'ZZZ', date: '2026-11-04' }),
        moduleRow({ currency: 'ZZZ', date: '2026-11-06', casinoGgr: 1 }),
        moduleRow({ currency: 'BAD' }),
      ],
      currencyMap: MAP,
    });
    assert.deepEqual(rows, custodial);
    assert.equal(rows[0], custodial[0]);
    assert.equal(warnings.length, 2);
    const zzz = warnings.find((w) => w.currency === 'ZZZ');
    assert.equal(zzz.code, UNMAPPED_MODULE_CURRENCY);
    assert.equal(zzz.tenantId, String(T1));
    assert.equal(zzz.source, 'mod:rounds');
    assert.equal(zzz.days, 2);
    assert.equal(zzz.from, '2026-11-04');
    assert.equal(zzz.to, '2026-11-06');
    assert.equal(zzz.excluded.casinoGgr, 21.004);
    assert.equal(zzz.excluded.feeRevenue, 7);
    assert.match(warnings.find((w) => w.currency === 'BAD').reason, /not a CORE currency/);
  });

  test('the reporting currency filter applies after mapping', () => {
    const { rows } = mergeFinanceDailyRows({ custodial: [], moduleRows: [moduleRow()], currencyMap: MAP, currency: 'TRY' });
    assert.deepEqual(rows, []);
    const usd = mergeFinanceDailyRows({ custodial: [], moduleRows: [moduleRow()], currencyMap: MAP, currency: 'USD' });
    assert.equal(usd.rows.length, 1);
  });
});

describe('consumers (database)', () => {
  let staff;
  let custodialTenant;
  let moduleTenant;
  let custodialPartner;
  let mixedPartner;
  let ngrDefinition;
  const FROM = '2026-11-01';
  const TO = '2026-11-30';

  /** Strip volatile and id fields from a statement/line for comparison. */
  const statementView = async (statement) => {
    const lines = await StatementLine.find({ statementId: statement._id }).sort({ date: 1, type: 1, tenantId: 1 }).lean();
    return {
      currency: statement.currency,
      grossAmount: statement.grossAmount,
      netAmount: statement.netAmount,
      finalAmount: statement.finalAmount,
      linesCount: statement.linesCount,
      metadata: JSON.parse(JSON.stringify(statement.metadata || {})),
      lines: lines.map(({ _id, statementId, createdAt, updatedAt, __v, ...rest }) => JSON.parse(JSON.stringify(rest))),
    };
  };
  const statementsOf = async (partner) => {
    const statements = await generatePartnerStatements({ partnerId: partner._id, periodStart: FROM, periodEnd: TO, staffId: staff._id });
    const views = await Promise.all(statements.map(statementView));
    return views.sort((a, b) => a.currency.localeCompare(b.currency));
  };
  const custodialOutputs = async () => ({
    reportTry: await getCrossTenantPerformanceReport({ from: FROM, to: TO, currency: 'TRY' }),
    reportTryByDay: await getCrossTenantPerformanceReport({ from: FROM, to: TO, currency: 'TRY', groupBy: 'day' }),
    sportsTry: await getSportsbookOddsReport({ from: FROM, to: TO, currency: 'TRY' }),
    portfolio: await getPortfolioMetrics(custodialPartner._id, { from: FROM, to: TO }),
    tenantMetrics: await getTenantMetrics(custodialPartner._id, custodialTenant._id, { from: FROM, to: TO }),
    daily: await getPartnerDailyMetrics({ tenantId: custodialTenant._id, from: FROM, to: TO }),
    statements: await statementsOf(custodialPartner),
    calculatorInput: (await loadFinanceDailyRows({ tenantIds: [custodialTenant._id], from: FROM, to: TO })).rows,
  });

  before(async () => {
    staff = await StaffAccount.create({ email: 't73@example.com', username: 't73', password: 'pwd', status: 'active' });
    custodialTenant = await Tenant.create({ key: 't73-custodial', name: 'Custodial', status: 'active' });
    moduleTenant = await Tenant.create({ key: 't73-module', name: 'Module', status: 'active', entitlements: { modules: ['mod'] } });
    custodialPartner = await Partner.create({ key: 't73-pc', name: 'Custodial partner', capabilities: ['metrics.read'], createdBy: staff._id });
    mixedPartner = await Partner.create({ key: 't73-pm', name: 'Module tenant partner', capabilities: ['metrics.read'], createdBy: staff._id });
    ngrDefinition = await NgrDefinition.create({
      name: 't73-ngr', version: 1, ggrComponents: ['casino', 'sports'], createdBy: staff._id,
      items: [{ category: 'bonus', label: 'Bonus', source: 'stat_field', params: { field: 'bonusCost' }, enabled: true }],
    });
    const validFrom = new Date('2026-11-01T00:00:00.000Z');
    await PartnerOperatorLink.create({
      partnerId: custodialPartner._id, tenantId: custodialTenant._id, validFrom, validTo: null, createdBy: staff._id,
      commercialTerms: { model: 'revshare_ngr', base: 'ngr', rate: 0.25, ngrDefinitionId: ngrDefinition._id, ngrDefinitionVersion: 1 },
    });
    await PartnerOperatorLink.create({
      partnerId: mixedPartner._id, tenantId: moduleTenant._id, validFrom, validTo: null, createdBy: staff._id,
      commercialTerms: { model: 'revshare_ggr', rate: 0.2 },
    });

    await TenantDailyStat.create([
      { tenantId: custodialTenant._id, date: '2026-11-05', currency: 'TRY', casinoTurnover: 5000.1, casinoGgr: 700.3, sportsTurnover: 900, sportsGgrRealized: 80.07, bonusCost: 33.3, activePlayers: 3, deposits: 1200 },
      { tenantId: custodialTenant._id, date: '2026-11-06', currency: 'TRY', casinoTurnover: 100, casinoGgr: -40.1, sportsTurnover: 10, sportsGgrRealized: 0.1, activePlayers: 12 },
      { tenantId: custodialTenant._id, date: '2026-11-06', currency: 'USD', casinoTurnover: 60, casinoGgr: 6.66, activePlayers: 2 },
      { tenantId: moduleTenant._id, date: '2026-11-05', currency: 'USD', casinoTurnover: 400, casinoGgr: 1000, activePlayers: 4 },
    ]);
  });

  test('M5: custodial-only tenants and partners are byte-identical before and after module figures exist', async () => {
    const before = await custodialOutputs();
    // The calculator input is the raw custodial collection, unchanged.
    assert.deepEqual(before.calculatorInput, await TenantDailyStat.find({ tenantId: custodialTenant._id, date: { $gte: FROM, $lte: TO } }).lean());

    await seedModuleCurrencyMappings(SEED_MODULE_CURRENCY_MAPPINGS);
    await TenantModuleDailyStat.create([
      { tenantId: moduleTenant._id, source: 'mod:rounds', product: 'mod', date: '2026-11-05', currency: 'tUSD', casinoTurnover: 250.5, casinoGgr: 500.25, bonusCost: 0, feeRevenue: 12, feeRevenueCount: 3, rounds: 40, activePlayers: 2 },
      { tenantId: moduleTenant._id, source: 'mod:rounds', product: 'mod', date: '2026-11-07', currency: 'USDC', casinoTurnover: 10, casinoGgr: 4, feeRevenue: 1.5, feeRevenueCount: 1, rounds: 2, activePlayers: 1 },
      { tenantId: moduleTenant._id, source: 'mod:rounds', product: 'mod', date: '2026-11-08', currency: 'ZZZ', casinoTurnover: 99, casinoGgr: 99, feeRevenue: 9, feeRevenueCount: 9 },
    ]);
    const after = await custodialOutputs();
    // Platform-wide TRY reports hold only custodial TRY rows (the module rows map to USD).
    assert.deepEqual(after.reportTry.report, before.reportTry.report);
    assert.deepEqual(after.reportTry.totals, before.reportTry.totals);
    assert.deepEqual(after.reportTryByDay.report, before.reportTryByDay.report);
    assert.deepEqual(after.sportsTry.report, before.sportsTry.report);
    assert.deepEqual(after.sportsTry.totals, before.sportsTry.totals);
    for (const key of ['portfolio', 'tenantMetrics', 'daily', 'statements', 'calculatorInput']) {
      assert.deepEqual(after[key], before[key], key);
      assert.equal(JSON.stringify(after[key]), JSON.stringify(before[key]), `${key} serializes identically`);
    }
    assert.equal(before.statements.length, 2, 'TRY and USD statements');
    assert.equal(before.statements[0].metadata.feeRevenue, undefined);
  });

  test('revenue share and statement amounts for a mixed tenant include module GGR once; fee revenue is its own figure', async () => {
    const run = () => statementsOf(mixedPartner);
    const first = await run();
    const second = await run();
    assert.deepEqual(second, first, 'regeneration is idempotent');

    assert.deepEqual(first.map((s) => s.currency), ['USD'], 'module-only days add no other currency');
    const usd = first[0];
    // Custodial 1000 + module 500.25 (11-05), module-only 4 (11-07); ZZZ excluded.
    // 20% of each day: 300.05 + 0.80 = 300.85
    assert.equal(usd.grossAmount, 300.85);
    assert.equal(usd.finalAmount, 300.85);
    assert.equal(usd.linesCount, 2);
    const moduleLines = usd.lines.filter((l) => l.tenantId === String(moduleTenant._id));
    assert.deepEqual(moduleLines.map((l) => [l.date, l.baseAmount, l.amount]), [['2026-11-05', 1500.25, 300.05], ['2026-11-07', 4, 0.8]]);
    assert.deepEqual(moduleLines[0].metadata.moduleFigures.sources, ['mod:rounds']);
    assert.equal(moduleLines[0].metadata.moduleFigures.casinoGgr, 500.25);
    assert.equal(moduleLines[0].metadata.moduleFigures.feeRevenue, 12);
    assert.deepEqual(usd.metadata.feeRevenue, { amount: 13.5, count: 4 }, 'fee revenue reported, not in any amount');
    assert.equal(usd.metadata.moduleCurrencyWarnings.length, 1);
    assert.equal(usd.metadata.moduleCurrencyWarnings[0].currency, 'ZZZ');
    assert.equal(usd.metadata.moduleCurrencyWarnings[0].excluded.casinoGgr, 99);
  });

  test('NGR includes module bonus cost as the same deduction input', async () => {
    await TenantModuleDailyStat.updateOne({ tenantId: moduleTenant._id, date: '2026-11-07' }, { $set: { bonusCost: 2 } });
    try {
      const { rows } = await loadFinanceDailyRows({ tenantIds: [moduleTenant._id], from: FROM, to: TO });
      const byCurrency = calculateCommissionForPeriod({
        partner: { defaultCommercialTerms: { model: 'revshare_ngr', base: 'ngr', rate: 0.5, ngrDefinitionId: ngrDefinition._id, ngrDefinitionVersion: 1 } },
        stats: rows,
        ngrDefinitions: [ngrDefinition.toObject()],
      });
      const line = byCurrency.USD.lines.find((l) => l.date === '2026-11-07');
      assert.equal(line.metadata.ggr, 4);
      assert.equal(line.metadata.totalDeductions, 2);
      assert.equal(line.baseAmount, 2);
      assert.equal(line.amount, 1);
      assert.equal(line.metadata.moduleFigures.bonusCost, 2);
    } finally {
      await TenantModuleDailyStat.updateOne({ tenantId: moduleTenant._id, date: '2026-11-07' }, { $set: { bonusCost: 0 } });
    }
  });

  test('platform reports include module GGR once, report fee revenue separately and warn about unmapped rows', async () => {
    const report = await getCrossTenantPerformanceReport({ from: FROM, to: TO, currency: 'USD' });
    const moduleItem = report.report.find((r) => r.key === 't73-module');
    assert.equal(moduleItem.casinoGgr, 1504.25, '1000 + 500.25 + 4');
    assert.equal(moduleItem.totalGgr, 1504.25);
    assert.equal(moduleItem.casinoTurnover, 660.5);
    assert.equal(moduleItem.feeRevenue, 13.5);
    assert.equal(moduleItem.name, 'Module', 'module-only days carry the tenant');
    const custodialItem = report.report.find((r) => r.key === 't73-custodial');
    assert.equal(custodialItem.feeRevenue, 0);
    assert.equal(report.totals.totalGgr, 1510.91);
    assert.equal(report.totals.feeRevenue, 13.5);
    assert.deepEqual(report.warnings.map((w) => [w.tenantId, w.currency]), [[String(moduleTenant._id), 'ZZZ']]);

    const sports = await getSportsbookOddsReport({ from: FROM, to: TO, currency: 'USD' });
    assert.equal(sports.warnings.length, 1);
    assert.equal(sports.report.find((r) => r.tenantKey === 't73-module').sportsGgr, 0);
  });

  test('partner metrics include module figures once and their fee revenue', async () => {
    const portfolio = await getPortfolioMetrics(mixedPartner._id, { from: FROM, to: TO });
    // Custodial 1000 + module 500.25 + 4 (ZZZ excluded).
    assert.equal(portfolio.totals.casinoGgr, 1504.25);
    assert.equal(portfolio.totals.feeRevenue, 13.5);
    assert.equal(portfolio.totals.feeRevenueCount, 4);
    assert.equal(portfolio.warnings.length, 1);

    const tenant = await getTenantMetrics(mixedPartner._id, moduleTenant._id, { from: FROM, to: TO });
    assert.equal(tenant.metrics.casinoGgr, 1504.25);
    assert.equal(tenant.metrics.activePlayers, 7, '4 custodial + 2 + 1 module');

    const daily = await getPartnerDailyMetrics({ tenantId: moduleTenant._id, from: FROM, to: TO });
    assert.deepEqual(daily.map((d) => [d.date, d.currency, d.casinoGgr, d.feeRevenue]), [
      ['2026-11-05', 'USD', 1500.25, 12],
      ['2026-11-07', 'USD', 4, 1.5],
    ]);
    assert.equal(daily[1].activePlayers, '<5');
  });

  test('the currency table: seeded rows, operator edits kept, invalid mappings reported', async () => {
    await Setting.updateOne({ scope: 'platform', tenantId: null, key: `${MODULE_CURRENCY_KEY_PREFIX}USDC` }, { $set: { value: JSON.stringify({ currency: 'EUR', rate: 0.9 }) } });
    await Setting.create({ scope: 'platform', tenantId: null, brandId: null, key: `${MODULE_CURRENCY_KEY_PREFIX}WRONG`, value: '{"currency":"XXX","rate":1}' });
    assert.deepEqual(await seedModuleCurrencyMappings(SEED_MODULE_CURRENCY_MAPPINGS), [], 'nothing re-inserted');
    const map = await loadModuleCurrencyMap();
    assert.deepEqual(map.mappings.get('tUSD'), { currency: 'USD', rate: 1 });
    assert.deepEqual(map.mappings.get('USDC'), { currency: 'EUR', rate: 0.9 }, 'operator edit kept');
    assert.match(map.invalid.get('WRONG'), /not a CORE currency/);
    await Setting.updateOne({ scope: 'platform', tenantId: null, key: `${MODULE_CURRENCY_KEY_PREFIX}USDC` }, { $set: { value: JSON.stringify({ currency: 'USD', rate: 1 }) } });
    await Setting.deleteOne({ key: `${MODULE_CURRENCY_KEY_PREFIX}WRONG` });
  });
});

describe('migration 0012', () => {
  test('defers in single mode; seeds idempotently in multi mode', async () => {
    await Setting.deleteMany({ key: { $regex: `^${MODULE_CURRENCY_KEY_PREFIX.replace(/\./g, '\\.')}` } });
    process.env.TENANCY_MODE = 'single';
    try {
      assert.deepEqual(await migration.up(), { deferred: true });
      assert.equal(await Setting.countDocuments({ scope: 'platform', key: { $regex: '^finance\\.' } }), 0);
    } finally {
      process.env.TENANCY_MODE = 'multi';
    }
    assert.deepEqual(await migration.up(), { seeded: ['tUSD', 'USDC'] });
    assert.deepEqual(await migration.up(), { seeded: [] });
    const rows = await Setting.find({ scope: 'platform', key: { $regex: '^finance\\.' } }).sort({ key: 1 }).lean();
    assert.deepEqual(rows.map((r) => [r.key, JSON.parse(r.value)]), [
      ['finance.moduleCurrency.USDC', { currency: 'USD', rate: 1 }],
      ['finance.moduleCurrency.tUSD', { currency: 'USD', rate: 1 }],
    ]);
  });
});

describe('daily aggregation job', () => {
  test('schedule: yesterday and today, next run at 00:30 UTC', () => {
    assert.deepEqual(daysToAggregate(new Date('2026-11-29T00:30:00.000Z')), ['2026-11-28', '2026-11-29']);
    assert.equal(msUntilNextRun(new Date('2026-11-29T00:00:00.000Z')), 30 * 60 * 1000);
    assert.equal(msUntilNextRun(new Date('2026-11-29T00:30:00.000Z')), 24 * 60 * 60 * 1000);
    assert.equal(msUntilNextRun(new Date('2026-11-29T23:30:00.000Z')), 60 * 60 * 1000);
    const job = startTenantDailyStatsJob({ run: async () => [] });
    job.stop();
  });

  test('runs every active or suspended tenant for both days in its currency, and is idempotent', async () => {
    const DAY = '2026-11-20';
    const now = new Date(`${DAY}T00:30:00.000Z`);
    const active = await Tenant.create({ key: 't73-job-a', name: 'Job A', status: 'active', entitlements: { modules: ['mod'] } });
    const suspended = await Tenant.create({ key: 't73-job-s', name: 'Job S', status: 'suspended' });
    await Tenant.create({ key: 't73-job-c', name: 'Job C', status: 'closed' });
    const player = await runWithTenant(active._id, () => User.create({ username: 't73job', email: 't73job@example.com', password: 'test-password' }));
    await runWithTenant(active._id, () => CasinoRound.create({
      userId: player._id, gameId: 'g', bet: 30, payout: 10, net: -20, balanceBefore: 100, balanceAfter: 80,
      currency: 'TRY', createdAt: new Date('2026-11-19T10:00:00Z'),
    }));

    const calls = [];
    const fakeResults = await runTenantDailyStatsJobOnce({
      now,
      aggregate: async (tenantId, day, options) => { calls.push([String(tenantId), day, options.currency]); },
      resolveCurrency: async () => 'TRY',
    });
    const jobTenants = new Set([String(active._id), String(suspended._id)]);
    const ownCalls = calls.filter(([tenantId]) => jobTenants.has(tenantId));
    assert.deepEqual(ownCalls.sort(), [
      [String(active._id), '2026-11-19', 'TRY'], [String(active._id), DAY, 'TRY'],
      [String(suspended._id), '2026-11-19', 'TRY'], [String(suspended._id), DAY, 'TRY'],
    ].sort());
    assert.equal(fakeResults.some((r) => r.error), false);

    const registry = createExtensionRegistry({ findTenant: async (id) => (String(id) === String(active._id) ? active.toObject() : null) });
    registry.register({
      key: 'mod',
      financeSources: [{
        key: 'rounds',
        lookbackDays: 1,
        dailyStats: async (tenantId, range) => [{ date: range.from, currency: 'tUSD', casinoGgr: 2, casinoTurnover: 5, feeRevenue: 0.25, feeRevenueCount: 1 }],
      }],
    });
    const realRun = () => runTenantDailyStatsJobOnce({
      now,
      aggregate: (tenantId, day, options) => aggregateTenantDailyStat(tenantId, day, { ...options, registry }),
      resolveCurrency: async () => 'TRY',
    });
    const snapshot = async () => ({
      custodial: (await TenantDailyStat.find({ tenantId: { $in: [active._id, suspended._id] } }).sort({ tenantId: 1, date: 1 }).lean())
        .map(({ _id, createdAt, updatedAt, computedAt, __v, ...rest }) => rest),
      module: (await TenantModuleDailyStat.find({ tenantId: active._id }).sort({ date: 1 }).lean())
        .map(({ _id, createdAt, updatedAt, computedAt, __v, ...rest }) => rest),
    });
    const results = await realRun();
    assert.equal(results.filter((r) => jobTenants.has(String(r.tenantId))).some((r) => r.error), false);
    const first = await snapshot();
    assert.equal(first.custodial.length, 4, 'two days × two tenants');
    assert.equal(first.custodial.find((r) => String(r.tenantId) === String(active._id) && r.date === '2026-11-19').casinoGgr, 20);
    assert.deepEqual(first.module.map((r) => r.date), ['2026-11-18', '2026-11-19'], 'each day with its lookback');

    await realRun();
    await realRun();
    assert.deepEqual(await snapshot(), first, 'a re-run changes nothing');

    const { rows } = await loadFinanceDailyRows({ tenantIds: [active._id], from: '2026-11-18', to: DAY, currency: 'USD' });
    assert.deepEqual(rows.map((r) => [r.date, r.casinoGgr, r.feeRevenue]), [['2026-11-18', 2, 0.25], ['2026-11-19', 2, 0.25]]);
  });

  test('a failing day is reported for its tenant without stopping the others', async () => {
    const results = await runTenantDailyStatsJobOnce({
      now: new Date('2026-11-20T00:30:00.000Z'),
      aggregate: async (tenantId, day) => { if (day === '2026-11-19') throw new Error('boom'); },
      resolveCurrency: async () => 'TRY',
    });
    assert.ok(results.length >= 2);
    assert.ok(results.every((r) => r.error instanceof AggregateError));
  });
});
