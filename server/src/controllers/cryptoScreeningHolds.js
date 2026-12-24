import { createError } from '../middleware/error.js';
import { tenantFilter } from '../tenancy/tenantFilter.js';
import { extensions } from '../extensions/index.js';
import { broadcastAdminCounts } from '../services/adminCounts.js';
import {
  SCREENING_HOLD_STATES, listScreeningHolds, releaseScreeningHold, returnScreeningHold, screeningHoldView,
} from '../services/cryptoDeposits.js';

/**
 * Crypto deposits held by wallet screening (`screening_held`, docs/product/14-compliance-policy.md#wallet-screening):
 * finance staff list them and release (credit as a normal deposit) or return (never credit) each one.
 */

/** GET /api/admin/crypto/screening-holds?state=held|released|returned&page&limit */
export async function list(req, res, next) {
  try {
    const state = typeof req.query.state === 'string' && req.query.state ? req.query.state : 'held';
    if (!SCREENING_HOLD_STATES.includes(state)) throw createError(400, 'VALIDATION_ERROR', 'Unknown state');
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    res.json(await listScreeningHolds(tenantFilter(req), { state, page, limit }));
  } catch (e) { next(e); }
}

/** POST /api/admin/crypto/screening-holds/:id/release { note? } */
export async function release(req, res, next) {
  try {
    // A noncustodial tenant has no platform balance to credit (410 CUSTODIAL_DISABLED).
    await extensions.assertCustodialMoney(req.tenant?.id ? String(req.tenant.id) : undefined);
    const { note = '' } = req.validated ?? {};
    const result = await releaseScreeningHold(tenantFilter(req), req.params.id, { actorId: req.user.id, note });
    const hold = screeningHoldView(result.deposit.toObject ? result.deposit.toObject() : result.deposit);
    req.auditAfter = { decision: 'released', depositId: hold.id, txHash: hold.txHash, amount: hold.amount, note, duplicate: result.duplicate };
    if (!result.duplicate) broadcastAdminCounts();
    res.json({ hold, duplicate: result.duplicate, ...(result.balanceAfter !== undefined ? { newBalance: result.balanceAfter } : {}) });
  } catch (e) { next(e); }
}

/** POST /api/admin/crypto/screening-holds/:id/return { reason } */
export async function returnHold(req, res, next) {
  try {
    const { reason } = req.validated;
    const result = await returnScreeningHold(tenantFilter(req), req.params.id, { actorId: req.user.id, reason });
    const hold = screeningHoldView(result.deposit.toObject ? result.deposit.toObject() : result.deposit);
    req.auditAfter = { decision: 'returned', depositId: hold.id, txHash: hold.txHash, amount: hold.amount, reason, duplicate: result.duplicate };
    if (!result.duplicate) broadcastAdminCounts();
    res.json({ hold, duplicate: result.duplicate });
  } catch (e) { next(e); }
}
