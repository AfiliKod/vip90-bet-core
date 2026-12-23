import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import TournamentEntry from '../models/TournamentEntry.js';
import { createError } from '../middleware/error.js';
import { tenantFilter } from '../tenancy/tenantFilter.js';
import { getActiveCurrency } from '../currency/index.js';
import {
  computePool, perEntryContribution, distributePrizes, rankEntries, maskName, phaseOf, DEFAULT_PRIZE_PERCENTS,
} from '../services/tournaments/engine.js';
import {
  joinTournament, refreshTournament, settleTournament, cancelTournament, addDemoPlayers,
  isDemoModeOn, isAutopilotOn, setAutopilot, ensureDemoAutopilot,
} from '../services/tournaments/service.js';
import { rewardRestrictions, tournamentRestriction } from '../services/rewardRestrictions.js';

function idFilter(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw createError(404, 'NOT_FOUND', 'Tournament not found');
  return tenantFilter(req, { _id: req.params.id });
}

/** Prize per rank for the current pool, as if every paid rank were taken. */
function prizeTable(t) {
  const percents = t.prizePercents?.length ? t.prizePercents : DEFAULT_PRIZE_PERCENTS;
  const fake = percents.map((_, i) => ({ score: percents.length - i }));
  return distributePrizes(t.prizePool, percents, rankEntries(fake)).map((e, i) => ({ rank: i + 1, percent: percents[i], prize: e.prize }));
}

function publicView(t, now = new Date()) {
  return {
    id: String(t._id),
    title: t.title,
    description: t.description,
    imageUrl: t.imageUrl,
    scope: t.scope,
    scoring: t.scoring,
    currency: t.currency,
    startsAt: t.startsAt,
    endsAt: t.endsAt,
    phase: phaseOf(t, now),
    entryFee: t.entryFee,
    chargesEntryFee: !t.isDemo && t.entryFee > 0,
    perEntry: perEntryContribution(t),
    guaranteedPool: t.guaranteedPool,
    maxPool: t.maxPool,
    prizePool: t.prizePool || computePool(t, t.participantCount || 0),
    participantCount: t.participantCount || 0,
    maxParticipants: t.maxParticipants,
    minBet: t.minBet,
    minOdds: t.minOdds,
    paidPlaces: (t.prizePercents || []).length,
    isDemo: Boolean(t.isDemo),
    demoTemplate: t.demoTemplate || null,
  };
}

function leaderRow(e, { reveal = false } = {}) {
  return {
    rank: e.rank,
    name: reveal ? e.username : maskName(e.username),
    score: e.score,
    prize: e.prize,
    prizeStatus: e.prizeStatus,
  };
}

async function topRows(t, limit) {
  const rows = await TournamentEntry.find({ tournamentId: t._id, rank: { $ne: null } })
    .sort({ rank: 1, joinedAt: 1 }).limit(limit).lean();
  return rows.map((e) => leaderRow(e));
}

// ─── Player ──────────────────────────────────────────────────────────────────

const LIST_PHASES = {
  running: (now) => ({ status: 'published', startsAt: { $lte: now }, endsAt: { $gt: now } }),
  upcoming: (now) => ({ status: 'published', startsAt: { $gt: now } }),
  finished: (now) => ({
    $or: [{ status: { $in: ['finished', 'settled'] } }, { status: 'published', endsAt: { $lte: now } }],
    endsAt: { $gte: new Date(now.getTime() - 30 * 24 * 3600e3) },
  }),
};

export async function list(req, res, next) {
  try {
    const now = new Date();
    const phase = LIST_PHASES[req.query.phase] ? req.query.phase : 'running';
    const sort = phase === 'upcoming' ? { startsAt: 1 } : phase === 'running' ? { endsAt: 1 } : { endsAt: -1 };
    const items = await Tournament.find(tenantFilter(req, LIST_PHASES[phase](now))).sort(sort).limit(30).lean();
    const out = await Promise.all(items.map(async (t) => ({ ...publicView(t, now), top: await topRows(t, 3) })));
    res.set('Cache-Control', 'no-store');
    res.json({ items: out });
  } catch (e) { next(e); }
}

export async function detail(req, res, next) {
  try {
    const t = await Tournament.findOne({ ...idFilter(req), status: { $ne: 'draft' } }).lean();
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    res.set('Cache-Control', 'no-store');
    res.json({ tournament: publicView(t), leaderboard: await topRows(t, 100), prizes: prizeTable(t), scoresUpdatedAt: t.scoresUpdatedAt });
  } catch (e) { next(e); }
}

export async function me(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req)).select('_id').lean();
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    const e = await TournamentEntry.findOne({ tournamentId: t._id, userId: req.user.id }).lean();
    res.set('Cache-Control', 'no-store');
    res.json({ entry: e ? { ...leaderRow(e, { reveal: true }), joinedAt: e.joinedAt, entryFeePaid: e.entryFeePaid } : null });
  } catch (e) { next(e); }
}

export async function join(req, res, next) {
  try {
    const result = await joinTournament({ tournamentFilter: idFilter(req), userId: req.user.id });
    res.status(201).json(result);
  } catch (e) { next(e); }
}

// ─── Admin ───────────────────────────────────────────────────────────────────

function adminView(t) {
  return {
    ...publicView(t),
    status: t.status,
    poolContributionPct: t.poolContributionPct,
    poolPerEntry: t.poolPerEntry,
    prizePercents: t.prizePercents,
    createdAt: t.createdAt,
    finishedAt: t.finishedAt,
    settledAt: t.settledAt,
    cancelledAt: t.cancelledAt,
  };
}

export async function adminList(req, res, next) {
  try {
    const items = await Tournament.find(tenantFilter(req)).sort({ startsAt: -1 }).limit(200).lean();
    res.json({
      items: items.map(adminView),
      // Noncustodial tenant: free-roll only; tournaments that still carry an entry fee are listed for a warning.
      rewards: await rewardRestrictions(items, tournamentRestriction),
      demo: { modeOn: isDemoModeOn(), autopilot: isDemoModeOn() ? await isAutopilotOn() : false },
      defaults: { prizePercents: [...DEFAULT_PRIZE_PERCENTS], currency: (await getActiveCurrency()).code },
    });
  } catch (e) { next(e); }
}

export async function adminGet(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req)).lean();
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    const entries = await TournamentEntry.find({ tournamentId: t._id }).sort({ rank: 1, score: -1, joinedAt: 1 }).limit(500).lean();
    entries.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
    res.json({
      tournament: adminView(t),
      prizes: prizeTable(t),
      entries: entries.map((e) => ({
        userId: String(e.userId), username: e.username, isDemo: e.isDemo, joinedAt: e.joinedAt, entryFeePaid: e.entryFeePaid,
        score: e.score, rank: e.rank, prize: e.prize, prizeStatus: e.prizeStatus, paidAt: e.paidAt, refundedAt: e.refundedAt,
      })),
    });
  } catch (e) { next(e); }
}

export async function adminCreate(req, res, next) {
  try {
    const v = req.validated;
    if (v.isDemo && !isDemoModeOn()) throw createError(403, 'DEMO_MODE_OFF', 'Demo mode is off');
    const { code } = await getActiveCurrency();
    const t = await Tournament.create({
      ...v,
      prizePercents: v.prizePercents?.length ? v.prizePercents : [...DEFAULT_PRIZE_PERCENTS],
      currency: code,
      status: 'draft',
      createdBy: req.user.id,
    });
    t.prizePool = computePool(t, 0);
    await t.save();
    res.status(201).json({ tournament: adminView(t.toObject()) });
  } catch (e) { next(e); }
}

// Once players have joined, the rules they joined under stay fixed.
const EDITABLE_WITH_ENTRIES = new Set(['title', 'description', 'imageUrl', 'endsAt', 'maxParticipants']);

export async function adminUpdate(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req));
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    if (['finished', 'settled', 'cancelled'].includes(t.status)) throw createError(409, 'TOURNAMENT_CLOSED', 'Tournament is closed');
    const v = req.validated;
    const locked = t.participantCount > 0 || t.status === 'published';
    for (const [k, val] of Object.entries(v)) {
      if (val === undefined) continue;
      if (locked && !EDITABLE_WITH_ENTRIES.has(k)) throw createError(409, 'FIELD_LOCKED', `"${k}" cannot change after publishing`);
      t[k] = val;
    }
    if (locked && v.endsAt && v.endsAt <= new Date()) throw createError(400, 'VALIDATION_ERROR', 'endsAt must be in the future');
    if (!(t.endsAt > t.startsAt)) throw createError(400, 'VALIDATION_ERROR', 'endsAt must be after startsAt');
    if (t.scoring === 'odds' && t.scope !== 'sports') throw createError(400, 'VALIDATION_ERROR', 'odds scoring needs the sports scope');
    t.prizePool = computePool(t, t.participantCount);
    await t.save();
    res.json({ tournament: adminView(t.toObject()) });
  } catch (e) { next(e); }
}

export async function adminPublish(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req));
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    if (t.status !== 'draft') throw createError(409, 'NOT_DRAFT', 'Only drafts can be published');
    if (t.endsAt <= new Date()) throw createError(400, 'VALIDATION_ERROR', 'endsAt must be in the future');
    t.status = 'published';
    t.prizePool = computePool(t, t.participantCount);
    await t.save();
    res.json({ tournament: adminView(t.toObject()) });
  } catch (e) { next(e); }
}

export async function adminDelete(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req));
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    if (t.status !== 'draft' || t.participantCount > 0) throw createError(409, 'NOT_DRAFT', 'Only drafts without entries can be deleted');
    await Tournament.deleteOne({ _id: t._id });
    res.json({ deleted: true });
  } catch (e) { next(e); }
}

/** Ends a published tournament now and computes the final standings. */
export async function adminEndNow(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req));
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    if (t.status !== 'published') throw createError(409, 'NOT_RUNNING', 'Only published tournaments can be ended');
    const now = new Date();
    if (t.startsAt > now) t.startsAt = new Date(now.getTime() - 1000);
    t.endsAt = now;
    await t.save();
    await refreshTournament(t, { now: new Date(now.getTime() + 1) });
    res.json({ tournament: adminView(await Tournament.findById(t._id).lean()) });
  } catch (e) { next(e); }
}

export async function adminRefresh(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req));
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    await refreshTournament(t);
    res.json({ tournament: adminView(await Tournament.findById(t._id).lean()) });
  } catch (e) { next(e); }
}

export async function adminSettle(req, res, next) {
  try {
    const result = await settleTournament({ tournamentFilter: idFilter(req), adminId: req.user.id });
    req.auditAfter = result;
    res.json(result);
  } catch (e) { next(e); }
}

export async function adminCancel(req, res, next) {
  try {
    const result = await cancelTournament({ tournamentFilter: idFilter(req), adminId: req.user.id });
    req.auditAfter = result;
    res.json(result);
  } catch (e) { next(e); }
}

export async function adminAddDemoPlayers(req, res, next) {
  try {
    const t = await Tournament.findOne(idFilter(req));
    if (!t) throw createError(404, 'NOT_FOUND', 'Tournament not found');
    const result = await addDemoPlayers(t, req.validated.count);
    if (result.reason === 'NO_SEED_USERS') throw createError(400, 'NO_SEED_USERS', 'Load demo users first (Demo Data → Users)');
    res.json(result);
  } catch (e) { next(e); }
}

export async function adminSetAutopilot(req, res, next) {
  try {
    if (!isDemoModeOn()) throw createError(403, 'DEMO_MODE_OFF', 'Demo mode is off');
    await setAutopilot(req.validated.enabled);
    const created = req.validated.enabled ? await ensureDemoAutopilot() : null;
    res.json({ autopilot: req.validated.enabled, created: created?.created ?? 0, reason: created?.reason ?? null });
  } catch (e) { next(e); }
}
