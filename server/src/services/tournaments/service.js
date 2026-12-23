import mongoose from 'mongoose';
import Tournament from '../../models/Tournament.js';
import TournamentEntry from '../../models/TournamentEntry.js';
import User from '../../models/User.js';
import Setting from '../../models/Setting.js';
import { adjustBalance, createTransaction } from '../ledger.js';
import { withTransactionRetry } from '../../utils/transactionRetry.js';
import { evaluateEligibility } from '../responsibleGaming.js';
import { createError } from '../../middleware/error.js';
import { getDemoFlags } from '../../config/tenancy.js';
import { getActiveCurrency } from '../../currency/index.js';
import { computePool, rankEntries, distributePrizes, phaseOf } from './engine.js';
import {
  resolveRewardRoute, isNoncustodialRoute, creditReward, deliverRewardPayouts,
} from '../rewardPayout.js';
import { computeScores } from './scoring.js';
import { chargesEntryFee } from '../rewardRestrictions.js';

/**
 * Tournament operations (spec: docs/superpowers/specs/2026-12-05-tournaments-design.md).
 *
 * Money moves only here, and only on the player's own join or an admin action:
 * every movement is one ledger row with an idempotency key, written in the same
 * Mongo transaction as the balance change and the entry update. Demo
 * tournaments never touch the ledger.
 *
 * Prizes and refunds are credited through the reward-payout path (../rewardPayout.js):
 * unchanged ledger rows for a custodial tenant; for a noncustodial tenant a
 * `RewardPayout` row (same key) delivered to the product module after the commit.
 * A noncustodial tenant has no platform balance to take an entry fee from, so a
 * paid entry is refused there (`409 PAID_ENTRY_UNAVAILABLE`): free-roll only.
 */

export const AUTOPILOT_KEY = 'tournaments.demo.autopilot';

export function isDemoModeOn(env = process.env) {
  return getDemoFlags(env).data === true;
}

async function withTxn(fn) {
  const session = await mongoose.startSession();
  try {
    return await withTransactionRetry(session, () => fn(session));
  } finally {
    await session.endSession();
  }
}

/** Recomputes the cached participant count and pool from the entries. */
export async function syncPool(t) {
  const count = await TournamentEntry.countDocuments({ tournamentId: t._id });
  const prizePool = computePool(t, count);
  await Tournament.updateOne({ _id: t._id }, { $set: { participantCount: count, prizePool } });
  return { participantCount: count, prizePool };
}

/**
 * A player joins. Free and demo-tournament entries write no ledger row; a paid
 * entry debits the fee (requireFunds) after the responsible-gaming check.
 * @param {{ tournamentFilter: object, userId: any, now?: Date }} args
 */
export async function joinTournament({ tournamentFilter, userId, now = new Date() }) {
  const t = await Tournament.findOne(tournamentFilter);
  if (!t || t.status === 'draft') throw createError(404, 'NOT_FOUND', 'Tournament not found');
  const phase = phaseOf(t, now);
  if (phase !== 'upcoming' && phase !== 'running') throw createError(409, 'TOURNAMENT_CLOSED', 'Tournament is not open for entries');
  if (t.maxParticipants > 0 && t.participantCount >= t.maxParticipants) throw createError(409, 'TOURNAMENT_FULL', 'Tournament is full');
  if (await TournamentEntry.exists({ tournamentId: t._id, userId })) throw createError(409, 'ALREADY_JOINED', 'Already joined');

  const fee = chargesEntryFee(t) ? Number(t.entryFee) : 0;
  if (fee > 0 && isNoncustodialRoute(await resolveRewardRoute())) {
    throw createError(409, 'PAID_ENTRY_UNAVAILABLE', 'Paid tournament entries are not available for this operator');
  }
  try {
    if (fee === 0) {
      const user = await User.findById(userId).select('username isSeed').lean();
      if (!user) throw createError(404, 'USER_NOT_FOUND', 'User not found');
      await TournamentEntry.create({ tournamentId: t._id, userId, username: user.username, joinedAt: now });
    } else {
      const { code } = await getActiveCurrency();
      if (code !== t.currency) throw createError(409, 'CURRENCY_MISMATCH', 'Tournament currency differs from the wallet currency');
      await withTxn(async (session) => {
        const user = await User.findById(userId).session(session);
        if (!user) throw createError(404, 'USER_NOT_FOUND', 'User not found');
        if (evaluateEligibility(user, 'bet', { amount: fee }) !== 'ALLOW') {
          throw createError(403, 'RESPONSIBLE_GAMING_BLOCK', 'Responsible gaming limits do not allow this entry');
        }
        const adjusted = await adjustBalance(userId, -fee, { session, requireFunds: true });
        if (!adjusted) throw createError(400, 'INSUFFICIENT_BALANCE', 'Insufficient balance');
        await createTransaction({
          userId, type: 'tournament_entry', amount: -fee,
          balanceBefore: adjusted.balanceBefore, balanceAfter: adjusted.balanceAfter,
          referenceId: t._id, note: `Tournament entry: ${t.title}`,
          idempotencyKey: `tournament_entry_${t._id}_${userId}`, source: 'player',
        }, { session });
        await TournamentEntry.create([{
          tournamentId: t._id, userId, username: user.username, joinedAt: now, entryFeePaid: fee,
        }], { session });
      });
    }
  } catch (e) {
    if (e?.code === 11000 || e?.code === 'DUPLICATE_TRANSACTION') throw createError(409, 'ALREADY_JOINED', 'Already joined');
    throw e;
  }
  return syncPool(t);
}

const ENTRY_UPDATE_CHUNK = 50;

/**
 * Entry updates as tenant-scoped `updateOne` calls, a chunk at a time. Not
 * `bulkWrite`: the tenancy plugin cannot inspect bulk operations and refuses
 * them outside a platform run, and this runs in the tenant's context (the
 * per-tenant job and the tenant admin API).
 * @param {{ filter: object, update: object }[]} updates
 */
async function updateEntries(updates) {
  for (let i = 0; i < updates.length; i += ENTRY_UPDATE_CHUNK) {
    await Promise.all(updates.slice(i, i + ENTRY_UPDATE_CHUNK)
      .map(({ filter, update }) => TournamentEntry.updateOne(filter, update)));
  }
}

/** Writes rank, score and (preview or final) prize of every entry. */
async function writeStandings(t, entries, prizeStatus) {
  const ranked = distributePrizes(t.prizePool, t.prizePercents, rankEntries(entries));
  await updateEntries(ranked.map((e) => ({
    filter: { _id: e._id },
    update: { $set: {
      score: e.score, rank: e.rank, prize: e.prize,
      ...(prizeStatus ? { prizeStatus: e.prize > 0 ? prizeStatus : 'none' } : {}),
    } },
  })));
  return ranked;
}

/**
 * Per-minute refresh of one published tournament: scores of real players from
 * recorded play, pool, ranks and prize preview; at endsAt the final standings
 * (prizes `pending`), and a demo tournament is settled right away.
 */
export async function refreshTournament(t, { now = new Date() } = {}) {
  if (t.status !== 'published') return { skipped: true };
  if (now < t.startsAt) { await syncPool(t); return { phase: 'upcoming' }; }
  const finishing = now >= t.endsAt;
  const entries = await TournamentEntry.find({ tournamentId: t._id }).lean();
  const real = entries.filter((e) => !e.isDemo);
  const scores = await computeScores(t, real, { now: finishing ? t.endsAt : now });
  for (const e of real) e.score = scores.get(String(e.userId)) || 0;

  const prizePool = computePool(t, entries.length);
  t.prizePool = prizePool;
  await writeStandings(t, entries, finishing ? 'pending' : null);
  const set = { participantCount: entries.length, prizePool, scoresUpdatedAt: now };
  if (finishing) Object.assign(set, { status: 'finished', finishedAt: now });
  const res = await Tournament.updateOne({ _id: t._id, status: 'published' }, { $set: set });
  if (finishing && res.modifiedCount && t.isDemo) await settleDemoTournament(t._id, { now });
  return { phase: finishing ? 'finished' : 'running', entries: entries.length };
}

/** Demo tournament: winners and losers are assigned, prizes are marked as demo payouts. */
export async function settleDemoTournament(tournamentId, { now = new Date() } = {}) {
  const t = await Tournament.findOne({ _id: tournamentId, isDemo: true, status: 'finished' });
  if (!t) return null;
  await TournamentEntry.updateMany({ tournamentId: t._id, prizeStatus: 'pending' }, { $set: { prizeStatus: 'demo', paidAt: now } });
  await Tournament.updateOne({ _id: t._id, status: 'finished' }, { $set: { status: 'settled', settledAt: now } });
  return { settled: true };
}

/**
 * Admin "pay prizes": one transaction per winner; an entry is claimed with a
 * conditional update (pending -> paid) so a second click pays nothing.
 */
export async function settleTournament({ tournamentFilter, adminId, now = new Date() }) {
  const t = await Tournament.findOne(tournamentFilter);
  if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
  if (t.isDemo) {
    if (t.status !== 'finished') throw createError(409, 'NOT_FINISHED', 'Tournament has not finished');
    await settleDemoTournament(t._id, { now });
    return { paid: 0, total: 0, demo: true };
  }
  if (t.status !== 'finished') throw createError(409, 'NOT_FINISHED', 'Tournament has not finished');
  const winners = await TournamentEntry.find({ tournamentId: t._id, prizeStatus: 'pending', prize: { $gt: 0 } }).lean();
  const route = winners.length ? await resolveRewardRoute() : null;
  let paid = 0;
  let total = 0;
  const payouts = [];
  for (const w of winners) {
    const done = await withTxn(async (session) => {
      const claimed = await TournamentEntry.findOneAndUpdate(
        { _id: w._id, prizeStatus: 'pending' },
        { $set: { prizeStatus: 'paid', paidAt: now } },
        { new: true, session },
      );
      if (!claimed) return false;
      const credited = await creditReward(route, {
        userId: w.userId, amount: claimed.prize, currency: t.currency, kind: 'tournament_prize',
        idempotencyKey: `tournament_prize_${t._id}_${w.userId}`,
        source: { type: 'tournament', id: t._id }, createdBy: adminId,
        metadata: { rank: claimed.rank, score: claimed.score },
        ledger: { type: 'tournament_prize', referenceId: t._id, note: `Tournament prize #${claimed.rank}: ${t.title}`, source: 'admin' },
      }, { session });
      if (!credited) throw createError(404, 'USER_NOT_FOUND', 'Winner account not found');
      return { prize: claimed.prize, payoutId: credited.payoutId };
    });
    if (done) {
      paid += 1;
      total += done.prize;
      if (done.payoutId) payouts.push(done.payoutId);
    }
  }
  const delivery = payouts.length ? await deliverRewardPayouts(payouts, { now }) : [];
  const left = await TournamentEntry.countDocuments({ tournamentId: t._id, prizeStatus: 'pending' });
  if (left === 0) await Tournament.updateOne({ _id: t._id, status: 'finished' }, { $set: { status: 'settled', settledAt: now, settledBy: adminId } });
  return {
    paid, total: Math.round(total * 100) / 100, remaining: left,
    ...(payouts.length ? { payouts: { delivered: delivery.filter((d) => d.status === 'paid').length, failed: delivery.filter((d) => d.status === 'failed').length } } : {}),
  };
}

/** Admin "cancel and refund": paid entry fees go back; prizes are never paid. */
export async function cancelTournament({ tournamentFilter, adminId, now = new Date() }) {
  const t = await Tournament.findOne(tournamentFilter);
  if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
  if (t.status === 'settled' || t.status === 'cancelled') throw createError(409, 'TOURNAMENT_CLOSED', 'Tournament is already closed');
  const marked = await Tournament.updateOne(
    { _id: t._id, status: { $in: ['draft', 'published', 'finished'] } },
    { $set: { status: 'cancelled', cancelledAt: now, cancelledBy: adminId } },
  );
  if (!marked.modifiedCount) throw createError(409, 'TOURNAMENT_CLOSED', 'Tournament is already closed');
  await TournamentEntry.updateMany({ tournamentId: t._id, prizeStatus: 'pending' }, { $set: { prizeStatus: 'none', prize: 0 } });
  const paidEntries = await TournamentEntry.find({ tournamentId: t._id, entryFeePaid: { $gt: 0 }, refundedAt: null }).lean();
  const route = paidEntries.length ? await resolveRewardRoute() : null;
  let refunded = 0;
  const payouts = [];
  for (const e of paidEntries) {
    const ok = await withTxn(async (session) => {
      const claimed = await TournamentEntry.findOneAndUpdate(
        { _id: e._id, refundedAt: null }, { $set: { refundedAt: now } }, { new: true, session },
      );
      if (!claimed) return false;
      const credited = await creditReward(route, {
        userId: e.userId, amount: claimed.entryFeePaid, currency: t.currency, kind: 'tournament_refund',
        idempotencyKey: `tournament_refund_${t._id}_${e.userId}`,
        source: { type: 'tournament', id: t._id }, createdBy: adminId,
        ledger: { type: 'tournament_refund', referenceId: t._id, note: `Tournament cancelled: ${t.title}`, source: 'admin' },
      }, { session });
      if (!credited) throw createError(404, 'USER_NOT_FOUND', 'Player account not found');
      return { payoutId: credited.payoutId };
    });
    if (ok) {
      refunded += 1;
      if (ok.payoutId) payouts.push(ok.payoutId);
    }
  }
  if (payouts.length) await deliverRewardPayouts(payouts, { now });
  return { refunded };
}

// ─── Demo mode ───────────────────────────────────────────────────────────────

/** Small deterministic "skill" per player so the same demo players tend to lead. */
function skillOf(userId) {
  const s = String(userId);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return 0.4 + (h % 1000) / 1000 * 1.6; // 0.4 .. 2.0
}

function demoIncrement(scoring, userId, rnd) {
  const k = skillOf(userId);
  if (scoring === 'odds') return rnd() < 0.25 ? Math.round((150 + rnd() * 600) * k) : 0;
  if (scoring === 'wins') return rnd() < 0.35 ? Math.round(rnd() * rnd() * 900 * k * 100) / 100 : 0;
  return Math.round((10 + rnd() * 240) * k * 100) / 100; // wager
}

/**
 * Assigns `count` seed players who are not in the tournament yet. Only demo
 * tournaments, only while demo mode is on, never after the tournament ended.
 */
export async function addDemoPlayers(t, count, { now = new Date(), rnd = Math.random, env = process.env } = {}) {
  if (!isDemoModeOn(env)) throw createError(403, 'DEMO_MODE_OFF', 'Demo mode is off');
  if (!t.isDemo) throw createError(409, 'NOT_DEMO_TOURNAMENT', 'Demo players can only join demo tournaments');
  if (t.status !== 'published' || now >= t.endsAt) throw createError(409, 'TOURNAMENT_CLOSED', 'Tournament is not open');
  const n = Math.max(0, Math.min(200, Math.floor(count)));
  if (!n) return { added: 0 };
  const taken = (await TournamentEntry.find({ tournamentId: t._id }).select('userId').lean()).map((e) => e.userId);
  const limit = t.maxParticipants > 0 ? Math.max(0, t.maxParticipants - taken.length) : n;
  const picks = await User.aggregate([
    { $match: { isSeed: true, _id: { $nin: taken } } },
    { $sample: { size: Math.min(n, limit) } },
    { $project: { username: 1 } },
  ]);
  if (!picks.length) return { added: 0, reason: 'NO_SEED_USERS' };
  const running = now >= t.startsAt;
  const elapsedMin = running ? (now - t.startsAt) / 60000 : 0;
  const docs = picks.map((u) => {
    let score = 0;
    if (running) for (let i = 0; i < Math.min(30, Math.ceil(elapsedMin / 20)); i++) score += demoIncrement(t.scoring, u._id, rnd);
    return {
      tournamentId: t._id, userId: u._id, username: u.username, isDemo: true,
      joinedAt: new Date(running ? t.startsAt.getTime() + rnd() * (now - t.startsAt) : now.getTime() - rnd() * 3600e3),
      score: Math.round(score * 100) / 100,
    };
  });
  await TournamentEntry.insertMany(docs, { ordered: false }).catch((e) => { if (e?.code !== 11000 && !e?.writeErrors) throw e; });
  await syncPool(t);
  return { added: docs.length };
}

/** One demo minute: demo players' scores move, sometimes new demo players join. */
export async function simulateDemoTick(t, { now = new Date(), rnd = Math.random, env = process.env } = {}) {
  if (!isDemoModeOn(env) || !t.isDemo || t.status !== 'published' || now >= t.endsAt) return { skipped: true };
  const target = t.maxParticipants > 0 ? t.maxParticipants : 80;
  if (t.participantCount < target && rnd() < 0.35) {
    await addDemoPlayers(t, 1 + Math.floor(rnd() * 3), { now, rnd, env });
  }
  if (now < t.startsAt) return { phase: 'upcoming' };
  const demo = await TournamentEntry.find({ tournamentId: t._id, isDemo: true }).select('userId score').lean();
  const ops = [];
  for (const e of demo) {
    if (rnd() > 0.45) continue;
    const inc = demoIncrement(t.scoring, e.userId, rnd);
    if (inc > 0) ops.push({ filter: { _id: e._id }, update: { $inc: { score: inc } } });
  }
  await updateEntries(ops);
  return { moved: ops.length };
}

export const DEMO_TEMPLATES = Object.freeze([
  { key: 'dailySlotRace', title: 'Daily Slot Race', scope: 'casino', scoring: 'wager', hours: 24, entryFee: 0, poolContributionPct: 0, poolPerEntry: 50, guaranteedPool: 5000 },
  { key: 'weekendSportsCup', title: 'Weekend Sports Cup', scope: 'sports', scoring: 'odds', hours: 48, entryFee: 100, poolContributionPct: 80, poolPerEntry: 0, guaranteedPool: 2500, minOdds: 1.5 },
  { key: 'highRoller', title: 'High Roller Showdown', scope: 'all', scoring: 'wins', hours: 12, entryFee: 500, poolContributionPct: 90, poolPerEntry: 0, guaranteedPool: 10000 },
  { key: 'midnightSprint', title: 'Midnight Sprint', scope: 'casino', scoring: 'wins', hours: 3, entryFee: 25, poolContributionPct: 80, poolPerEntry: 10, guaranteedPool: 1000 },
]);

export async function isAutopilotOn() {
  const row = await Setting.findOne({ key: AUTOPILOT_KEY }).lean();
  return row?.value === 'true' || row?.value === true;
}

export async function setAutopilot(enabled) {
  await Setting.findOneAndUpdate({ key: AUTOPILOT_KEY }, { key: AUTOPILOT_KEY, value: enabled ? 'true' : 'false' }, { upsert: true });
}

/** Creates a demo tournament from a template, starting at `startsAt`, with initial demo players. */
export async function createDemoTournament(template, startsAt, { now = new Date(), rnd = Math.random, env = process.env, players } = {}) {
  const { code } = await getActiveCurrency();
  const t = await Tournament.create({
    title: template.title, scope: template.scope, scoring: template.scoring, currency: code,
    startsAt, endsAt: new Date(startsAt.getTime() + template.hours * 3600e3), status: 'published',
    entryFee: template.entryFee, poolContributionPct: template.poolContributionPct, poolPerEntry: template.poolPerEntry,
    guaranteedPool: template.guaranteedPool, minOdds: template.minOdds || 1, isDemo: true, demoTemplate: template.key,
  });
  const initial = players ?? (startsAt <= now ? 20 + Math.floor(rnd() * 25) : 4 + Math.floor(rnd() * 10));
  await addDemoPlayers(t, initial, { now, rnd, env });
  return t;
}

/** Autopilot: keeps one running and two upcoming demo tournaments. */
export async function ensureDemoAutopilot({ now = new Date(), rnd = Math.random, env = process.env } = {}) {
  if (!isDemoModeOn(env) || !(await isAutopilotOn())) return { skipped: true };
  if (!(await User.exists({ isSeed: true }))) return { skipped: true, reason: 'NO_SEED_USERS' };
  const open = await Tournament.find({ isDemo: true, status: 'published', endsAt: { $gt: now } }).lean();
  const running = open.filter((t) => t.startsAt <= now).length;
  const upcoming = open.filter((t) => t.startsAt > now).length;
  const used = new Set(open.map((t) => t.demoTemplate));
  const pick = () => DEMO_TEMPLATES.find((tpl) => !used.has(tpl.key)) || DEMO_TEMPLATES[Math.floor(rnd() * DEMO_TEMPLATES.length)];
  const created = [];
  for (let i = running; i < 1; i++) {
    const tpl = pick(); used.add(tpl.key);
    const startsAt = new Date(now.getTime() - Math.min(tpl.hours * 0.5, 1 + rnd() * 5) * 3600e3);
    created.push(await createDemoTournament(tpl, startsAt, { now, rnd, env }));
  }
  for (let i = upcoming; i < 2; i++) {
    const tpl = pick(); used.add(tpl.key);
    const startsAt = new Date(now.getTime() + (1 + rnd() * 11) * 3600e3);
    created.push(await createDemoTournament(tpl, startsAt, { now, rnd, env }));
  }
  return { created: created.length };
}
