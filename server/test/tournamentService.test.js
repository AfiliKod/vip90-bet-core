import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Transaction from '../src/models/Transaction.js';
import CasinoRound from '../src/models/CasinoRound.js';
import Tournament from '../src/models/Tournament.js';
import TournamentEntry from '../src/models/TournamentEntry.js';
import Setting from '../src/models/Setting.js';
import { getActiveCurrency } from '../src/currency/index.js';
import {
  joinTournament, refreshTournament, settleTournament, cancelTournament,
  addDemoPlayers, simulateDemoTick, ensureDemoAutopilot, setAutopilot,
} from '../src/services/tournaments/service.js';

const DB = process.env.MONGODB_URI || 'mongodb://localhost:27017/betzone_test_tournament_service';
const DEMO_ENV = { DEMO_DATA: 'true' };
const H = 3600e3;
let seq = 0;
let currency;

async function player(balance = 1000, extra = {}) {
  seq += 1;
  return User.create({ username: `player${seq}x`, email: `p${seq}@example.test`, password: 'x'.repeat(60), balance, ...extra });
}
async function seeds(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await player(0, { isSeed: true }));
  return out;
}
async function tournament(over = {}) {
  const now = Date.now();
  return Tournament.create({
    title: 'T', scope: 'casino', scoring: 'wager', currency, status: 'published',
    startsAt: new Date(now - H), endsAt: new Date(now + H),
    entryFee: 100, poolContributionPct: 80, poolPerEntry: 0, guaranteedPool: 1000,
    prizePercents: [60, 40], ...over,
  });
}
const byId = (t) => ({ _id: t._id });

describe('tournament service', () => {
  before(async () => {
    await mongoose.connect(DB);
    await Promise.all([User, Transaction, TournamentEntry].map((m) => m.init()));
    ({ code: currency } = await getActiveCurrency());
  });
  after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => {
    await Promise.all([User, Transaction, CasinoRound, Tournament, TournamentEntry, Setting].map((m) => m.deleteMany({})));
  });

  it('a paid join debits the fee once, writes one ledger row and grows the pool', async () => {
    const u = await player(1000);
    const t = await tournament();
    const r = await joinTournament({ tournamentFilter: byId(t), userId: u._id });
    assert.deepEqual(r, { participantCount: 1, prizePool: 1080 });
    assert.equal((await User.findById(u._id)).balance, 900);
    const txs = await Transaction.find({ userId: u._id });
    assert.equal(txs.length, 1);
    assert.equal(txs[0].type, 'tournament_entry');
    assert.equal(txs[0].amount, -100);

    await assert.rejects(joinTournament({ tournamentFilter: byId(t), userId: u._id }), { code: 'ALREADY_JOINED' });
    assert.equal((await User.findById(u._id)).balance, 900);
  });

  it('concurrent joins of one player produce one entry and one debit', async () => {
    const u = await player(1000);
    const t = await tournament();
    const results = await Promise.allSettled([1, 2, 3].map(() => joinTournament({ tournamentFilter: byId(t), userId: u._id })));
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(await TournamentEntry.countDocuments({ tournamentId: t._id }), 1);
    assert.equal((await User.findById(u._id)).balance, 900);
    assert.equal(await Transaction.countDocuments({ userId: u._id }), 1);
  });

  it('refuses a join without funds, when closed, full, or blocked by responsible gaming', async () => {
    const poor = await player(50);
    const t = await tournament();
    await assert.rejects(joinTournament({ tournamentFilter: byId(t), userId: poor._id }), { code: 'INSUFFICIENT_BALANCE' });
    assert.equal(await TournamentEntry.countDocuments({}), 0);

    const ended = await tournament({ startsAt: new Date(Date.now() - 2 * H), endsAt: new Date(Date.now() - H) });
    await assert.rejects(joinTournament({ tournamentFilter: byId(ended), userId: poor._id }), { code: 'TOURNAMENT_CLOSED' });

    const full = await tournament({ maxParticipants: 1, entryFee: 0 });
    await joinTournament({ tournamentFilter: byId(full), userId: (await player())._id });
    await assert.rejects(joinTournament({ tournamentFilter: byId(full), userId: poor._id }), { code: 'TOURNAMENT_FULL' });

    const excluded = await player(1000, { responsibleLimits: { selfExclusionUntil: new Date(Date.now() + 24 * H) } });
    await assert.rejects(joinTournament({ tournamentFilter: byId(t), userId: excluded._id }), { code: 'RESPONSIBLE_GAMING_BLOCK' });
    assert.equal((await User.findById(excluded._id)).balance, 1000);
  });

  it('runs a real tournament end to end: scores, final standings, prizes paid once', async () => {
    const [a, b, c] = [await player(1000), await player(1000), await player(1000)];
    const t = await tournament();
    for (const u of [a, b, c]) await joinTournament({ tournamentFilter: byId(t), userId: u._id });
    await new Promise((r) => setTimeout(r, 20));
    const at = () => new Date(); // after every join
    await CasinoRound.collection.insertMany([
      { userId: a._id, gameId: 'g', bet: 50, payout: 0, net: -50, balanceBefore: 0, balanceAfter: 0, currency, createdAt: at(1000) },
      { userId: b._id, gameId: 'g', bet: 80, payout: 0, net: -80, balanceBefore: 0, balanceAfter: 0, currency, createdAt: at(1000) },
    ]);
    await refreshTournament(await Tournament.findById(t._id));
    const running = (await TournamentEntry.find({ tournamentId: t._id }).lean()).filter((e) => e.rank != null).sort((x, y) => x.rank - y.rank);
    assert.deepEqual(running.map((e) => [String(e.userId), e.rank]), [[String(b._id), 1], [String(a._id), 2]]);
    assert.equal((await Tournament.findById(t._id)).status, 'published');

    await Tournament.updateOne({ _id: t._id }, { $set: { endsAt: new Date() } });
    await refreshTournament(await Tournament.findById(t._id), { now: new Date(Date.now() + 1000) });
    const fin = await Tournament.findById(t._id);
    assert.equal(fin.status, 'finished');
    assert.equal(fin.prizePool, 1240);
    const pending = await TournamentEntry.find({ tournamentId: t._id, prizeStatus: 'pending' }).lean();
    assert.equal(pending.length, 2);

    const admin = new mongoose.Types.ObjectId();
    const first = await settleTournament({ tournamentFilter: byId(t), adminId: admin });
    assert.equal(first.paid, 2);
    assert.equal(first.total, 1240);
    const second = await settleTournament({ tournamentFilter: byId(t), adminId: admin }).catch((e) => e);
    assert.equal(second.code, 'NOT_FINISHED');
    assert.equal((await User.findById(b._id)).balance, 900 + 744);
    assert.equal((await User.findById(a._id)).balance, 900 + 496);
    assert.equal((await User.findById(c._id)).balance, 900);
    assert.equal(await Transaction.countDocuments({ type: 'tournament_prize' }), 2);
    assert.equal((await Tournament.findById(t._id)).status, 'settled');
  });

  it('cancel refunds paid entries once', async () => {
    const [a, b] = [await player(1000), await player(1000)];
    const t = await tournament();
    for (const u of [a, b]) await joinTournament({ tournamentFilter: byId(t), userId: u._id });
    const r = await cancelTournament({ tournamentFilter: byId(t), adminId: new mongoose.Types.ObjectId() });
    assert.equal(r.refunded, 2);
    assert.equal((await User.findById(a._id)).balance, 1000);
    await assert.rejects(cancelTournament({ tournamentFilter: byId(t), adminId: null }), { code: 'TOURNAMENT_CLOSED' });
    assert.equal(await Transaction.countDocuments({ type: 'tournament_refund' }), 2);
  });

  it('demo: seed players only in demo tournaments and only in demo mode', async () => {
    await seeds(5);
    const real = await tournament();
    await assert.rejects(addDemoPlayers(real, 3, { env: DEMO_ENV }), { code: 'NOT_DEMO_TOURNAMENT' });
    const demo = await tournament({ isDemo: true });
    await assert.rejects(addDemoPlayers(demo, 3, { env: {} }), { code: 'DEMO_MODE_OFF' });
    const r = await addDemoPlayers(demo, 3, { env: DEMO_ENV });
    assert.equal(r.added, 3);
    const again = await addDemoPlayers(await Tournament.findById(demo._id), 10, { env: DEMO_ENV });
    assert.equal(again.added, 2, 'never the same seed player twice');
    assert.equal((await Tournament.findById(demo._id)).participantCount, 5);
  });

  it('demo: a real player joins a demo tournament for free; at the end winners are assigned without any ledger row', async () => {
    await seeds(6);
    const demo = await tournament({ isDemo: true, entryFee: 100 });
    await addDemoPlayers(demo, 6, { env: DEMO_ENV });
    const u = await player(1000);
    await joinTournament({ tournamentFilter: byId(demo), userId: u._id });
    assert.equal((await User.findById(u._id)).balance, 1000);
    for (let i = 0; i < 5; i++) await simulateDemoTick(await Tournament.findById(demo._id), { env: DEMO_ENV });

    await Tournament.updateOne({ _id: demo._id }, { $set: { endsAt: new Date() } });
    await refreshTournament(await Tournament.findById(demo._id), { now: new Date(Date.now() + 1000) });
    const fin = await Tournament.findById(demo._id);
    assert.equal(fin.status, 'settled');
    const entries = await TournamentEntry.find({ tournamentId: demo._id }).lean();
    const winners = entries.filter((e) => e.prizeStatus === 'demo');
    assert.ok(winners.length >= 1 && winners.length <= 2);
    assert.ok(entries.some((e) => e.prizeStatus === 'none'), 'losers too');
    assert.equal(await Transaction.countDocuments({}), 0);
  });

  it('demo autopilot keeps one running and two upcoming demo tournaments', async () => {
    await seeds(30);
    assert.deepEqual(await ensureDemoAutopilot({ env: DEMO_ENV }), { skipped: true });
    await setAutopilot(true);
    const r = await ensureDemoAutopilot({ env: DEMO_ENV });
    assert.equal(r.created, 3);
    const now = new Date();
    const open = await Tournament.find({ isDemo: true }).lean();
    assert.equal(open.filter((t) => t.startsAt <= now).length, 1);
    assert.equal(open.filter((t) => t.startsAt > now).length, 2);
    assert.ok(open.every((t) => t.participantCount > 0));
    assert.equal((await ensureDemoAutopilot({ env: DEMO_ENV })).created, 0);
  });
});
