// UF-2: a responsible-gaming event applied late lands in its own period. applyStatsDelta
// takes the time the event happened (`at`): a loss/deposit from last week or last month
// must not be counted into the current week/month, and it must not move that period's
// stamp (so a stale period is still reset on the next write). Rounded to 6 decimals.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import {
  applyStatsDelta, getWeekStart, getMonthStart,
} from '../src/services/responsibleGaming.js';

const TEST_DB = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vip90_test_rg_stats_period';

// A Wednesday, 10:00 local time, so "this week" has a Monday before it and the
// previous week / previous month are unambiguous.
const Now = new Date(2026, 10, 18, 10, 0, 0);
// Sunday of Now's week (Now is a Wednesday), i.e. the previous week unless Now is Monday.
const lastWeekSunday = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - 3, 12, 0, 0);
const lastMonthDay = (date, day) => new Date(date.getFullYear(), date.getMonth() - 1, day, 12, 0, 0);

describe('applyStatsDelta — late event lands in its own period', () => {
  before(async () => {
    await mongoose.connect(TEST_DB);
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await User.deleteMany({});
  });

  const mkUser = () => User.create({ username: `rg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, email: `rg_${Date.now()}@example.com`, password: 'pass123' });

  it('today\'s event counts into all three periods', async () => {
    const user = await mkUser();
    const r = applyStatsDelta(user, 'deposits', 100, { now: Now, at: Now });
    assert.deepEqual(r, { ...r, daily: true, weekly: true, monthly: true });
    await user.save();
    const fresh = await User.findById(user._id);
    assert.equal(fresh.dailyStats.deposits, 100);
    assert.equal(fresh.weeklyStats.deposits, 100);
    assert.equal(fresh.monthlyStats.deposits, 100);
  });

  it('an event from the previous week does not touch today or this week', async () => {
    const user = await mkUser();
    applyStatsDelta(user, 'losses', 250, { now: Now, at: lastWeekSunday(Now) });
    await user.save();
    const fresh = await User.findById(user._id);
    assert.equal(fresh.dailyStats.losses, 0);
    assert.equal(fresh.weeklyStats.losses, 0, 'a late event must not land in the current week');
    assert.equal(fresh.monthlyStats.losses, 250, 'even same month, the month is still the event\'s period');
  });

  it('an event from the previous month does not touch any current period', async () => {
    const user = await mkUser();
    const at = lastMonthDay(Now, 10);
    const r = applyStatsDelta(user, 'losses', 70, { now: Now, at });
    assert.deepEqual({ weekly: r.weekly, monthly: r.monthly }, { weekly: false, monthly: false });
    await user.save();
    const fresh = await User.findById(user._id);
    assert.equal(fresh.dailyStats.losses, 0);
    assert.equal(fresh.weeklyStats.losses, 0);
    assert.equal(fresh.monthlyStats.losses, 0);
  });

  it('a stale period is reset and still not stamped by a late event', async () => {
    const previousMonth = lastMonthDay(Now, 10);
    const previousDay = lastWeekSunday(Now);
    const user = await User.create({
      username: 'rg_stale', email: 'rg_stale@example.com', password: 'pass123',
      dailyStats: { deposits: 500, losses: 0, wagers: 0, lastUpdated: previousDay },
      weeklyStats: { deposits: 500, losses: 0, wagers: 0, weekStart: getWeekStart(previousDay) },
      monthlyStats: { deposits: 500, losses: 0, wagers: 0, monthStart: getMonthStart(previousMonth) },
    });
    applyStatsDelta(user, 'deposits', 10, { now: Now, at: previousMonth });
    await user.save();
    const fresh = await User.findById(user._id);
    assert.equal(fresh.dailyStats.deposits, 0, 'an older day\'s deposit is reset, not re-stamped as today');
    assert.equal(fresh.weeklyStats.deposits, 0);
    assert.equal(fresh.monthlyStats.deposits, 0);
    assert.equal(new Date(fresh.dailyStats.lastUpdated).getTime(), previousDay.getTime());
    assert.equal(new Date(fresh.weeklyStats.weekStart).getTime(), getWeekStart(previousDay).getTime());
    assert.equal(new Date(fresh.monthlyStats.monthStart).getTime(), getMonthStart(previousMonth).getTime());
  });

  it('amounts are rounded to 6 decimals (chain token precision)', async () => {
    const user = await mkUser();
    applyStatsDelta(user, 'wagers', 0.1, { now: Now });
    applyStatsDelta(user, 'wagers', 0.2, { now: Now });
    await user.save();
    const fresh = await User.findById(user._id);
    assert.equal(fresh.dailyStats.wagers, 0.3);
    assert.equal(Object.is(fresh.dailyStats.wagers, 0.30000000000000004), false);
  });

  it('getWeekStart returns the Monday and getMonthStart the first day of the month', () => {
    const monday = getWeekStart(Now);
    assert.deepEqual([monday.getDay(), monday.getDate()], [1, 16]);
    const first = getMonthStart(Now);
    assert.deepEqual([first.getMonth(), first.getDate()], [10, 1]);
  });
});