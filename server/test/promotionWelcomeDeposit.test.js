// The welcome bonus is a deposit match: it can be claimed only after the first
// completed deposit, and pays matchPercent of that deposit capped at `amount`.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Transaction from '../src/models/Transaction.js';
import Promotion from '../src/models/Promotion.js';
import BonusWagering from '../src/models/BonusWagering.js';
import { claim } from '../src/controllers/promotions.js';
import { depositMatchBonus, matchPercentOf, requiresDeposit } from '../src/services/promotionBonus.js';

describe('depositMatchBonus (pure)', () => {
  it('pays matchPercent of the deposit, capped at amount', () => {
    assert.equal(depositMatchBonus({ amount: 1000 }, 300), 300);
    assert.equal(depositMatchBonus({ amount: 1000 }, 5000), 1000);
    assert.equal(depositMatchBonus({ amount: 1000, matchPercent: 50 }, 300), 150);
    assert.equal(depositMatchBonus({ amount: 1000, matchPercent: 200 }, 300), 600);
    assert.equal(depositMatchBonus({ amount: 1000, matchPercent: 33 }, 10.01), 3.3);
  });
  it('pays nothing without a positive deposit', () => {
    assert.equal(depositMatchBonus({ amount: 1000 }, 0), 0);
    assert.equal(depositMatchBonus({ amount: 1000 }, -50), 0);
    assert.equal(depositMatchBonus({ amount: 1000 }, undefined), 0);
  });
  it('an empty or invalid matchPercent means 100', () => {
    assert.equal(matchPercentOf({}), 100);
    assert.equal(matchPercentOf({ matchPercent: null }), 100);
    assert.equal(matchPercentOf({ matchPercent: 0 }), 100);
    assert.equal(matchPercentOf({ matchPercent: 25 }), 25);
  });
  it('only the welcome type requires a deposit', () => {
    assert.equal(requiresDeposit({ type: 'welcome' }), true);
    for (const type of ['trial', 'freeBet', 'reload']) assert.equal(requiresDeposit({ type }), false);
  });
});

const URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/welcome_deposit_test';
let connected = false;
try {
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 2000 });
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  connected = Boolean(hello.setName);
  if (!connected) await mongoose.disconnect();
} catch { /* skip */ }
const opts = { skip: !connected && 'MongoDB replica set not available' };
after(async () => { if (connected) { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); } });

async function mkUser(balance = 0) {
  const n = `wd_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  return User.create({ username: n, email: `${n}@example.test`, password: 'x', balance });
}
const mkWelcome = (extra = {}) => Promotion.create({ type: 'welcome', title: 'Welcome', amount: 1000, wageringMultiplier: 10, deadlineDays: 30, ...extra });
async function deposit(user, amount, extra = {}) {
  await Transaction.create({ userId: user._id, type: 'deposit', amount, balanceBefore: 0, balanceAfter: amount, status: 'completed', ...extra });
  await User.updateOne({ _id: user._id }, { $inc: { balance: amount } });
}
async function callClaim(user, promo) {
  const req = { params: { id: String(promo._id) }, user: { id: String(user._id) }, validated: { acceptedBonusTerms: true } };
  const out = { body: null, err: null };
  const res = { status() { return this; }, json(b) { out.body = b; return this; } };
  await claim(req, res, (e) => { out.err = e; });
  return out;
}

describe('welcome bonus claim', () => {
  it('without a deposit: 400 DEPOSIT_REQUIRED, no credit, no claim recorded', opts, async () => {
    const user = await mkUser(0);
    const promo = await mkWelcome();
    const out = await callClaim(user, promo);
    assert.equal(out.err?.status, 400);
    assert.equal(out.err?.code, 'DEPOSIT_REQUIRED');
    assert.equal((await User.findById(user._id)).balance, 0);
    assert.equal((await Promotion.findById(promo._id)).claimedBy.length, 0);
    assert.equal(await Transaction.countDocuments({ userId: user._id, type: 'bonus' }), 0);
    assert.equal(await BonusWagering.countDocuments({ userId: user._id }), 0);
  });

  it('pending or failed deposits do not count', opts, async () => {
    const user = await mkUser(0);
    const promo = await mkWelcome();
    await Transaction.create({ userId: user._id, type: 'deposit', amount: 500, balanceBefore: 0, balanceAfter: 0, status: 'pending' });
    await Transaction.create({ userId: user._id, type: 'deposit', amount: 500, balanceBefore: 0, balanceAfter: 0, status: 'failed' });
    assert.equal((await callClaim(user, promo)).err?.code, 'DEPOSIT_REQUIRED');
  });

  it('after a 300 deposit: credits 300 (100%), wagering on the credited bonus', opts, async () => {
    const user = await mkUser(0);
    const promo = await mkWelcome();
    await deposit(user, 300);
    const out = await callClaim(user, promo);
    assert.equal(out.err, null, out.err?.message);
    assert.equal(out.body.bonusAmount, 300);
    assert.equal(out.body.balance, 600);
    const [w] = await BonusWagering.find({ userId: user._id });
    assert.equal(w.bonusAmount, 300);
    assert.equal(w.wageringRequired, 3000);
    const [tx] = await Transaction.find({ userId: user._id, type: 'bonus' });
    assert.equal(tx.amount, 300);
    assert.ok(tx.metadata?.depositTransactionId, 'bonus row links the deposit');
  });

  it('a large deposit is capped at the promotion amount', opts, async () => {
    const user = await mkUser(0);
    const promo = await mkWelcome();
    await deposit(user, 5000);
    const out = await callClaim(user, promo);
    assert.equal(out.body.bonusAmount, 1000);
    assert.equal(out.body.balance, 6000);
  });

  it('uses the FIRST deposit and the configured matchPercent', opts, async () => {
    const user = await mkUser(0);
    const promo = await mkWelcome({ matchPercent: 50 });
    await deposit(user, 200, { createdAt: new Date(Date.now() - 60_000) });
    await deposit(user, 4000);
    const out = await callClaim(user, promo);
    assert.equal(out.body.bonusAmount, 100);
  });

  it('non-welcome types still credit their fixed amount without a deposit', opts, async () => {
    const user = await mkUser(0);
    const promo = await Promotion.create({ type: 'trial', title: 'Trial', amount: 50, wageringMultiplier: 10 });
    const out = await callClaim(user, promo);
    assert.equal(out.err, null, out.err?.message);
    assert.equal(out.body.bonusAmount, 50);
  });
});
