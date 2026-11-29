// Run with the root runner's guarded MongoDB preload. Do not load .env here:
// model index definitions must be compiled with TENANCY_MODE genuinely unset.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

delete process.env.TENANCY_MODE;
delete process.env.TENANCY_ENFORCEMENT;
process.env.NODE_ENV = 'test';
process.env.CLIENT_URL = 'https://single.example.test,https://www.example.test';

const { getTenancyMode, setTenantIdBackfillComplete } = await import('../../src/config/tenancy.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Transaction } = await import('../../src/models/Transaction.js');
const { default: Event } = await import('../../src/models/Event.js');
const { default: Bet } = await import('../../src/models/Bet.js');
const { default: Promotion } = await import('../../src/models/Promotion.js');
const { default: BonusWagering } = await import('../../src/models/BonusWagering.js');
const { default: Setting } = await import('../../src/models/Setting.js');
const { default: Tenant } = await import('../../src/models/Tenant.js');
const { default: Domain } = await import('../../src/models/Domain.js');
const { deposit, withdraw } = await import('../../src/controllers/transactions.js');
const { place } = await import('../../src/controllers/bets.js');
const { claim } = await import('../../src/controllers/promotions.js');
const { setDefaultTenantId } = await import('../../src/tenancy/defaultTenantId.js');
const { runWithTenant } = await import('../../src/tenancy/context.js');
const { adminRoom, clientsRoom, chatRoom } = await import('../../src/tenancy/tenantKeys.js');
const { getTenantBaseUrl, getTenantOrigin } = await import('../../src/tenancy/tenantBaseUrl.js');
const { getSiteName, setBrandingField, invalidateBranding } = await import('../../src/branding/index.js');
const { saveScopedSetting } = await import('../../src/services/settings.js');
const { mongoLoad, mongoSave } = await import('../../src/config/secretSettingsStore.js');
const { setActiveCurrency } = await import('../../src/currency/index.js');
const { setIO } = await import('../../src/services/socketEmitter.js');
const { emitGameUpdate, subscribeToGameStream, unsubscribeFromGameStream } = await import('../../src/services/liveGameStream.js');

const DEFAULT = new mongoose.Types.ObjectId('000000000000000000000101');
let sequence = 0;

before(async () => {
  // The shared preload rewrites this legacy test endpoint to TEST_MONGO_URI,
  // validates it and adds the checkout suffix. Never connect without the guard.
  await mongoose.connect('mongodb://127.0.0.1:27017/core_test_regression_single_custodial');
  for (const model of Object.values(mongoose.models)) await model.init();
  await Tenant.create({ _id: DEFAULT, key: 'default', name: 'Default', isDefault: true });
});

beforeEach(async () => {
  assert.equal(process.env.TENANCY_MODE, undefined);
  assert.equal(getTenancyMode(), 'single');
  setTenantIdBackfillComplete(false);
  setDefaultTenantId(DEFAULT);
  setIO(null);
  await Setting.deleteMany({});
  invalidateBranding();
  await setActiveCurrency('TRY', null);
});

after(async () => {
  setDefaultTenantId(null);
  setIO(null);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// Same minimal player/controller fixtures as promotionWelcomeDeposit.test.js;
// no fake wallet, ledger, provider or settlement implementation.
function player(balance = 0) {
  const username = `single_${++sequence}`;
  return User.create({ username, email: `${username}@example.test`, password: 'x', balance });
}

async function invoke(handler, user, validated = {}, params = {}) {
  const out = { status: 200, body: null, error: null };
  const res = {
    status(code) { out.status = code; return this; },
    json(body) { out.body = body; return this; },
  };
  await handler({ user: { id: String(user._id) }, validated, body: {}, params }, res, e => { out.error = e; });
  if (out.error) throw out.error;
  return out;
}

async function ledger(user) {
  const rows = await Transaction.find({ userId: user._id }).sort({ createdAt: 1, _id: 1 }).lean();
  return rows.map(({ type, amount, balanceBefore, balanceAfter, status, currency, walletId }) =>
    ({ type, amount, balanceBefore, balanceAfter, status, currency, walletId }));
}
const row = (type, amount, balanceBefore, balanceAfter) =>
  ({ type, amount, balanceBefore, balanceAfter, status: 'completed', currency: 'TRY', walletId: 'main' });

function liveBroadcast() {
  const calls = [];
  setIO({ of: namespace => ({ to: room => ({ emit: (event, payload) => calls.push({ namespace, room, event, payload }) }) }) });
  subscribeToGameStream('test-subscriber', 'crash');
  try { emitGameUpdate('crash', { multiplier: 2 }); }
  finally { unsubscribeFromGameStream('test-subscriber', 'crash'); }
  return calls;
}

async function placeSingle(user) {
  const event = await Event.create({
    sport: 'football', league: 'Test', homeTeam: { name: 'A' }, awayTeam: { name: 'B' },
    status: 'upcoming', startTime: new Date(Date.now() + 3600_000),
    markets: [{ type: 'maç_sonucu', odds: [{ id: 'o1', label: '1', value: 2, isActive: true }] }],
  });
  const result = await invoke(place, user, {
    type: 'single', stake: 20,
    selections: [{ eventId: String(event._id), marketType: 'maç_sonucu', oddId: 'o1', oddLabel: '1', oddValue: 2, eventLabel: 'A - B' }],
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.newBalance, 80);
  return { event, bet: result.body.bet };
}

describe('S2', () => {
  it('0010 defers with mode unset and preserves all six named global unique indexes', async () => {
    // Duplicate-email rejection is already proved by tenantUserUniqueSingle.test.js.
    const { default: migration } = await import('../../migrations/0010_tenancy_user_unique_per_tenant.js');
    const beforeIndexes = await User.collection.listIndexes().toArray();
    assert.deepEqual(await migration.up(), { deferred: true });
    const afterIndexes = await User.collection.listIndexes().toArray();
    assert.deepEqual(afterIndexes, beforeIndexes);
    for (const field of ['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId']) {
      const index = afterIndexes.find(i => i.name === `${field}_1`);
      assert.deepEqual(index?.key, { [field]: 1 });
      assert.equal(index?.unique, true, `${field}_1`);
    }
  });
});

describe('S4.deposit', () => {
  it('credits 125.50 to a 100 balance and writes exactly one completed deposit', async () => {
    const user = await player(100);
    assert.equal((await invoke(deposit, user, { amount: 125.5 })).body.newBalance, 225.5);
    assert.equal((await User.findById(user._id)).balance, 225.5);
    assert.deepEqual(await ledger(user), [row('deposit', 125.5, 100, 225.5)]);
    const tx = await Transaction.findOne({ userId: user._id });
    assert.equal(tx.source, 'player');
    assert.equal(tx.metadata.method, 'bank_transfer');
  });
});

describe('S4.withdraw', () => {
  it('withdraws 40.25 from 200 and rejects an overdraft without another row', async () => {
    const user = await player(200);
    assert.equal((await invoke(withdraw, user, { amount: 40.25 })).body.newBalance, 159.75);
    await assert.rejects(invoke(withdraw, user, { amount: 200 }),
      e => e.status === 400 && e.code === 'INSUFFICIENT_BALANCE');
    assert.equal((await User.findById(user._id)).balance, 159.75);
    assert.deepEqual(await ledger(user), [row('withdraw', -40.25, 200, 159.75)]);
  });
});

describe('S4.bonus', () => {
  it('matches a real completed 300 deposit once, with a linked bonus row and 3000 wagering', async () => {
    // No-deposit and pending/failed-deposit rejection: promotionWelcomeDeposit.test.js.
    const user = await player();
    const promo = await Promotion.create({ type: 'welcome', title: 'Welcome', amount: 1000, wageringMultiplier: 10, deadlineDays: 30 });
    await invoke(deposit, user, { amount: 300 });
    const result = await invoke(claim, user, { acceptedBonusTerms: true }, { id: String(promo._id) });
    assert.equal(result.body.bonusAmount, 300);
    assert.equal(result.body.balance, 600);
    assert.equal((await User.findById(user._id)).balance, 600);
    assert.deepEqual(await ledger(user), [row('deposit', 300, 0, 300), row('bonus', 300, 300, 600)]);
    const depositTx = await Transaction.findOne({ userId: user._id, type: 'deposit' });
    const bonusTx = await Transaction.findOne({ userId: user._id, type: 'bonus' });
    assert.equal(String(bonusTx.metadata.depositTransactionId), String(depositTx._id));
    const wagerings = await BonusWagering.find({ userId: user._id });
    assert.equal(wagerings.length, 1);
    assert.equal(wagerings[0].bonusAmount, 300);
    assert.equal(wagerings[0].wageringRequired, 3000);
    assert.equal((await Promotion.findById(promo._id)).claimedBy.length, 1);
  });
});

describe('S4.inhouse', () => {
  it('callback debit 25 then settlement credit 50 leaves 125 and two ledger rows', {
    todo: 'regression: private in-house wallet callback is absent from CORE',
  }, async () => {
    const user = await player(100);
    const { createApp } = await import('../../src/app.js');
    const server = createApp().listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      for (const body of [
        { type: 'debit', txnId: 'test-single-debit', amount: 25, bet: 25 },
        { type: 'settle', txnId: 'test-single-credit', payout: 50, bet: 25 },
      ]) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/inhouse-provider/callback`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, externalPlayerId: String(user._id), gameId: 'crash', roundId: 'test-single-round' }),
        });
        assert.equal(response.status, 200, JSON.stringify(await response.json()));
      }
      assert.equal((await User.findById(user._id)).balance, 125);
      assert.deepEqual(await ledger(user), [row('casino_bet', -25, 100, 75), row('casino_win', 50, 75, 125)]);
    } finally {
      await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
    }
  });
});

describe('S4.sportsbook', () => {
  it('places a 20 single at odds 2, leaving 80 and one linked bet transaction', async () => {
    const user = await player(100);
    const { bet } = await placeSingle(user);
    assert.equal(bet.status, 'pending');
    assert.equal(bet.potentialWin, 40);
    assert.equal(await Bet.countDocuments({ userId: user._id }), 1);
    assert.equal((await User.findById(user._id)).balance, 80);
    assert.deepEqual(await ledger(user), [row('bet', -20, 100, 80)]);
    assert.equal(String((await Transaction.findOne({ userId: user._id })).referenceId), String(bet._id));
  });

  it('settles the winning single once, leaving 120 and one 40 win row', {
    todo: 'regression: private sportsbook settlement engine is absent from CORE',
  }, async () => {
    const user = await player(100);
    const { event, bet } = await placeSingle(user);
    const { settle } = await import('../../src/controllers/admin.js');
    const result = await invoke(settle, user, { results: { maç_sonucu: '1' }, score: '1-0' }, { id: String(event._id) });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal((await Bet.findById(bet._id)).status, 'won');
    assert.equal((await User.findById(user._id)).balance, 120);
    assert.deepEqual(await ledger(user), [row('bet', -20, 100, 80), row('win', 40, 80, 120)]);
    await assert.rejects(invoke(settle, user, { results: { maç_sonucu: '1' } }, { id: String(event._id) }),
      e => e.status === 409 && e.code === 'ALREADY_SETTLED');
    assert.deepEqual(await ledger(user), [row('bet', -20, 100, 80), row('win', 40, 80, 120)]);
    assert.equal((await User.findById(user._id)).balance, 120);
  });
});

describe('S5.siteName', () => {
  it('uses the install host for the default placeholder and the configured name after an admin write', async () => {
    assert.equal(await getSiteName(), 'single.example.test');
    await setBrandingField('siteName', 'Single Test Brand', null);
    assert.equal(await getSiteName(), 'Single Test Brand');
  });

  it('keeps a pre-boot configured siteName after the default tenant is bound', {
    todo: 'regression: default tenant hides tenant-scoped branding rows with null tenantId',
  }, async () => {
    setDefaultTenantId(null);
    await setBrandingField('siteName', 'Existing Test Brand', null);
    setDefaultTenantId(DEFAULT);
    invalidateBranding();
    assert.equal(await getSiteName(), 'Existing Test Brand');
  });
});

describe('S5.urls', () => {
  it('keeps the first CLIENT_URL for site origin and generated links even with a verified primary Domain', async () => {
    await Domain.create({ tenantId: DEFAULT, host: 'marketing.example.test', isPrimary: true, verifiedAt: new Date() });
    await runWithTenant(DEFAULT, async () => {
      assert.equal(await getTenantBaseUrl(), 'https://single.example.test');
      assert.equal(await getTenantOrigin(), 'https://single.example.test');
      assert.equal(new URL('/verify-email?token=test-token', await getTenantBaseUrl()).href,
        'https://single.example.test/verify-email?token=test-token');
    });
  });
});

describe('S5.socketRooms', () => {
  it('keeps legacy admin, global clients, chat and live broadcast rooms before default-tenant boot', () => {
    setDefaultTenantId(null);
    assert.equal(adminRoom(), 'role:admin');
    assert.equal(clientsRoom(), null);
    assert.equal(chatRoom(null, 'support'), 'room:support');
    assert.deepEqual(liveBroadcast(), [{ namespace: '/live', room: 'game:crash', event: 'game:update', payload: { multiplier: 2 } }]);
  });

  for (const [name, actual, expected] of [
    ['admin', () => adminRoom(), 'role:admin'],
    ['clients', () => clientsRoom(), null],
    ['chat', () => chatRoom(null, 'support'), 'room:support'],
  ]) {
    it(`keeps the legacy ${name} room after default-tenant boot`, {
      todo: 'regression: single-mode default tenant prefixes socket rooms',
    }, () => assert.equal(actual(), expected));
  }

  it('keeps the legacy live broadcast room after default-tenant boot', {
    todo: 'regression: single-mode default tenant prefixes live broadcast rooms',
  }, () => {
    assert.deepEqual(liveBroadcast(), [{ namespace: '/live', room: 'game:crash', event: 'game:update', payload: { multiplier: 2 } }]);
  });
});

describe('S5.settingScopes', () => {
  it('updates one legacy row per key through both settings writers and retains key_1 unique', async () => {
    const key = 'regression.single.value';
    await Setting.collection.insertOne({ key, value: 'legacy' });
    assert.deepEqual(await mongoLoad([key]), { [key]: 'legacy' });
    await saveScopedSetting(key, 'scoped-write', null);
    await mongoSave(key, 'secret-store-write', null, { tenantId: DEFAULT, scope: 'tenant' });
    assert.equal(await Setting.countDocuments({ key }), 1);
    assert.deepEqual(await mongoLoad([key]), { [key]: 'secret-store-write' });
    const index = (await Setting.collection.listIndexes().toArray()).find(i => i.name === 'key_1');
    assert.deepEqual(index?.key, { key: 1 });
    assert.equal(index?.unique, true);
  });

  it('keeps settings written before default-tenant boot readable after boot', {
    todo: 'regression: default tenant hides tenant-scoped settings rows with null tenantId',
  }, async () => {
    const key = 'regression.single.beforeBoot';
    setDefaultTenantId(null);
    await saveScopedSetting(key, 'existing-value', null);
    assert.deepEqual(await mongoLoad([key]), { [key]: 'existing-value' });
    setDefaultTenantId(DEFAULT);
    assert.deepEqual(await mongoLoad([key]), { [key]: 'existing-value' });
  });
});
