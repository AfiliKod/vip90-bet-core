import mongoose from 'mongoose';
import RewardPayout, { REWARD_PAYOUT_STATUSES } from '../models/RewardPayout.js';
import { createError } from '../middleware/error.js';
import { tenantFilter } from '../tenancy/tenantFilter.js';
import { retryRewardPayoutNow } from '../services/rewardPayout.js';

/** Aggregation does not cast: the request tenant id as an ObjectId. */
const castTenant = (filter) => (filter.tenantId ? { ...filter, tenantId: new mongoose.Types.ObjectId(String(filter.tenantId)) } : filter);

const view = (r) => ({
  id: String(r._id),
  idempotencyKey: r.idempotencyKey,
  userId: String(r.userId),
  kind: r.kind,
  amount: r.amount,
  currency: r.currency,
  source: { type: r.sourceType, id: String(r.sourceId) },
  module: r.module,
  status: r.status,
  attempts: r.attempts,
  lastError: r.lastError ?? null,
  nextAttemptAt: r.nextAttemptAt,
  moduleRef: r.moduleRef,
  paidAt: r.paidAt,
  createdAt: r.createdAt,
});

/** GET /api/admin/reward-payouts?status=failed — the tenant's rewards handed to a product module. */
export async function list(req, res, next) {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    if (status && !REWARD_PAYOUT_STATUSES.includes(status)) throw createError(400, 'VALIDATION_ERROR', 'Unknown status');
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const rows = await RewardPayout.find(tenantFilter(req, status ? { status } : {}))
      .sort({ createdAt: -1 }).limit(limit).lean();
    const counts = await RewardPayout.aggregate([
      { $match: castTenant(tenantFilter(req, {})) },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]);
    res.json({
      payouts: rows.map(view),
      counts: Object.fromEntries(REWARD_PAYOUT_STATUSES.map((s) => [s, counts.find((c) => c._id === s)?.n ?? 0])),
    });
  } catch (e) { next(e); }
}

/** POST /api/admin/reward-payouts/:id/retry — deliver a pending or failed payout now. */
export async function retry(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw createError(404, 'NOT_FOUND', 'Reward payout not found');
    const row = await RewardPayout.findOne(tenantFilter(req, { _id: req.params.id })).select('_id status').lean();
    if (!row) throw createError(404, 'NOT_FOUND', 'Reward payout not found');
    const result = await retryRewardPayoutNow(row._id);
    if (!result) throw createError(409, 'NOT_RETRYABLE', `A ${row.status} payout cannot be retried`);
    const fresh = await RewardPayout.findOne(tenantFilter(req, { _id: row._id })).lean();
    res.json({ payout: view(fresh), result: result.status });
  } catch (e) { next(e); }
}
