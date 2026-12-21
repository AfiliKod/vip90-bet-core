import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Tournament from '../src/models/Tournament.js';
import TournamentEntry from '../src/models/TournamentEntry.js';
import { getActiveCurrency } from '../src/currency/index.js';
import * as ctrl from '../src/controllers/tournaments.js';

const DB = process.env.MONGODB_URI || 'mongodb://localhost:27017/betzone_test_tournament_routes';
const H = 3600e3;

async function call(handler, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      set(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; resolve(this); return this; },
    };
    handler({ query: {}, params: {}, ...req }, res, (err) => resolve({ statusCode: err.status || 500, body: { error: err.code } }));
  });
}

describe('tournament controllers', () => {
  let currency;
  before(async () => {
    await mongoose.connect(DB);
    ({ code: currency } = await getActiveCurrency());
  });
  after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => { await Promise.all([User, Tournament, TournamentEntry].map((m) => m.deleteMany({}))); });

  async function seedRunning() {
    const t = await Tournament.create({
      title: 'Race', scope: 'casino', scoring: 'wager', currency, status: 'published',
      startsAt: new Date(Date.now() - H), endsAt: new Date(Date.now() + H), guaranteedPool: 1000, prizePool: 1000,
      participantCount: 2, prizePercents: [70, 30],
    });
    const u = await User.create({ username: 'shadow_wolf1234', email: 'sw@example.test', password: 'x'.repeat(60) });
    await TournamentEntry.create([
      { tournamentId: t._id, userId: u._id, username: u.username, score: 50, rank: 1, prize: 700 },
      { tournamentId: t._id, userId: new mongoose.Types.ObjectId(), username: 'lucky_ace9876', score: 10, rank: 2, prize: 300 },
    ]);
    return { t, u };
  }

  it('lists running tournaments with masked top players and hides drafts', async () => {
    await seedRunning();
    await Tournament.create({ title: 'Draft', scope: 'casino', scoring: 'wager', currency, startsAt: new Date(), endsAt: new Date(Date.now() + H) });
    const res = await call(ctrl.list, { query: { phase: 'running' } });
    assert.equal(res.body.items.length, 1);
    const item = res.body.items[0];
    assert.equal(item.phase, 'running');
    assert.deepEqual(item.top.map((r) => r.name), ['sh***34', 'lu***76']);
    assert.equal(item.chargesEntryFee, false);
  });

  it('detail returns leaderboard and prize table; drafts and bad ids are 404', async () => {
    const { t } = await seedRunning();
    const res = await call(ctrl.detail, { params: { id: String(t._id) } });
    assert.equal(res.body.leaderboard.length, 2);
    assert.deepEqual(res.body.prizes.map((p) => p.prize), [700, 300]);
    assert.equal((await call(ctrl.detail, { params: { id: 'nope' } })).statusCode, 404);
    const d = await Tournament.create({ title: 'Draft', scope: 'casino', scoring: 'wager', currency, startsAt: new Date(), endsAt: new Date(Date.now() + H) });
    assert.equal((await call(ctrl.detail, { params: { id: String(d._id) } })).statusCode, 404);
  });

  it('me reveals only the caller\'s own row', async () => {
    const { t, u } = await seedRunning();
    const res = await call(ctrl.me, { params: { id: String(t._id) }, user: { id: String(u._id) } });
    assert.equal(res.body.entry.name, 'shadow_wolf1234');
    const other = await call(ctrl.me, { params: { id: String(t._id) }, user: { id: String(new mongoose.Types.ObjectId()) } });
    assert.equal(other.body.entry, null);
  });

  it('rules are locked after publishing; only title, description, image, end and capacity change', async () => {
    const { t } = await seedRunning();
    const locked = await call(ctrl.adminUpdate, { params: { id: String(t._id) }, validated: { entryFee: 5 } });
    assert.equal(locked.statusCode, 409);
    assert.equal(locked.body.error, 'FIELD_LOCKED');
    const ok = await call(ctrl.adminUpdate, { params: { id: String(t._id) }, validated: { title: 'Bigger race', endsAt: new Date(Date.now() + 2 * H) } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.tournament.title, 'Bigger race');
  });

  it('demo tournaments cannot be created while demo mode is off', async () => {
    const prev = process.env.DEMO_DATA;
    delete process.env.DEMO_DATA;
    const res = await call(ctrl.adminCreate, {
      user: { id: String(new mongoose.Types.ObjectId()) },
      validated: { title: 'Demo', scope: 'casino', scoring: 'wager', startsAt: new Date(), endsAt: new Date(Date.now() + H), isDemo: true },
    });
    if (prev !== undefined) process.env.DEMO_DATA = prev;
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error, 'DEMO_MODE_OFF');
  });
});
