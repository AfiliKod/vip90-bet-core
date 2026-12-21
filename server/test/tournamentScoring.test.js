import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import CasinoRound from '../src/models/CasinoRound.js';
import Bet from '../src/models/Bet.js';
import { computeScores } from '../src/services/tournaments/scoring.js';

const DB = process.env.MONGODB_URI || 'mongodb://localhost:27017/betzone_test_tournament_scoring';
const T0 = new Date('2026-12-05T10:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);
const u1 = new mongoose.Types.ObjectId();
const u2 = new mongoose.Types.ObjectId();

function round(userId, min, { bet = 0, payout = 0, net, note, currency = 'TRY', isSeed = false } = {}) {
  return {
    userId, gameId: 'g', provider: 'igames', bet, payout, net: net ?? payout - bet,
    balanceBefore: 0, balanceAfter: 0, currency, isSeed, createdAt: at(min), ...(note ? { note } : {}),
  };
}
function bet(userId, min, { stake = 10, totalOdds = 2, status = 'won', currency = 'TRY' } = {}) {
  return {
    userId, selections: [{ eventId: new mongoose.Types.ObjectId() }], type: 'single', stake, totalOdds,
    potentialWin: stake * totalOdds, status, currency, createdAt: at(min),
  };
}

const base = { startsAt: T0, endsAt: at(60), currency: 'TRY', minBet: 0, minOdds: 1 };
const entries = [{ userId: u1, joinedAt: at(-30) }, { userId: u2, joinedAt: at(20) }];

describe('computeScores', () => {
  before(async () => { await mongoose.connect(DB); });
  after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => {
    await CasinoRound.deleteMany({});
    await Bet.deleteMany({});
    await CasinoRound.collection.insertMany([
      round(u1, -5, { bet: 100 }),                 // before start
      round(u1, 5, { bet: 10 }),
      round(u1, 6, { payout: 50 }),
      round(u1, 7, { bet: 2 }),                    // below minBet in one case
      round(u1, 8, { bet: 20 }),
      round(u1, 9, { net: 20, note: 'bet_cancel' }), // the 20 stake was cancelled
      round(u1, 10, { bet: 30, currency: 'USD' }), // other currency
      round(u1, 11, { bet: 40, isSeed: true }),    // seed row
      round(u1, 70, { bet: 500 }),                 // after end
      round(u2, 10, { bet: 99 }),                  // before u2 joined
      round(u2, 25, { bet: 5, payout: 0 }),
    ]);
    await Bet.collection.insertMany([
      bet(u1, 5, { stake: 10, totalOdds: 2.5, status: 'won' }),
      bet(u1, 6, { stake: 10, totalOdds: 1.2, status: 'won' }),
      bet(u1, 7, { stake: 50, status: 'lost' }),
      bet(u1, 8, { stake: 80, status: 'cancelled' }),
      bet(u1, 9, { stake: 15, status: 'pending' }),
      bet(u2, 30, { stake: 4, totalOdds: 3, status: 'won' }),
    ]);
  });

  it('casino wager: stakes in the window, cancels taken back, other currency/seed/outside rows ignored', async () => {
    const s = await computeScores({ ...base, scope: 'casino', scoring: 'wager' }, entries, { now: at(90) });
    assert.equal(s.get(String(u1)), 12);
    assert.equal(s.get(String(u2)), 5);
  });

  it('casino wager honours minBet', async () => {
    const s = await computeScores({ ...base, scope: 'casino', scoring: 'wager', minBet: 5 }, entries, { now: at(90) });
    assert.equal(s.get(String(u1)), 10);
  });

  it('casino wins sums payouts', async () => {
    const s = await computeScores({ ...base, scope: 'casino', scoring: 'wins' }, entries, { now: at(90) });
    assert.equal(s.get(String(u1)), 50);
    assert.equal(s.get(String(u2)), 0);
  });

  it('sports odds: 100 x odds of winning bets above minOdds', async () => {
    const s = await computeScores({ ...base, scope: 'sports', scoring: 'odds', minOdds: 1.5 }, entries, { now: at(90) });
    assert.equal(s.get(String(u1)), 250);
    assert.equal(s.get(String(u2)), 300);
  });

  it('sports wager counts pending/won/lost but never cancelled', async () => {
    const s = await computeScores({ ...base, scope: 'sports', scoring: 'wager' }, entries, { now: at(90) });
    assert.equal(s.get(String(u1)), 85);
  });

  it('scope all adds casino and sports', async () => {
    const s = await computeScores({ ...base, scope: 'all', scoring: 'wins' }, entries, { now: at(90) });
    assert.equal(s.get(String(u1)), 50 + 25 + 12);
  });

  it('only counts up to now while running', async () => {
    const s = await computeScores({ ...base, scope: 'casino', scoring: 'wager' }, entries, { now: at(6) });
    assert.equal(s.get(String(u1)), 10);
    assert.equal(s.get(String(u2)), 0);
  });
});
