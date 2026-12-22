import { scopeTenantId } from '../tenancy/tenantFilter.js';
import mongoose from 'mongoose';
import Promotion from '../models/Promotion.js';
import User from '../models/User.js';
import BonusWagering from '../models/BonusWagering.js';
import Transaction from '../models/Transaction.js';
import { createError } from '../middleware/error.js';
import { withTransactionRetry } from '../utils/transactionRetry.js';
import { resolveClaimAmount, requiresDeposit } from '../services/promotionBonus.js';
import {
  resolveRewardRoute, isNoncustodialRoute, creditReward, deliverRewardPayouts,
} from '../services/rewardPayout.js';
import { getActiveCurrency } from '../currency/index.js';

export async function list(req, res, next) {
  try {
    const filter = { isActive: true };
    const scopedTenant = scopeTenantId(req);
    if (scopedTenant) filter.tenantId = scopedTenant;
    const promos = await Promotion.find(filter);
    res.json({ promotions: promos });
  } catch(e) { next(e); }
}

export async function claim(req, res, next) {
  try {
    // Phase A5 — Bonus T&C zorunlu
    // SECURITY FIX (M4): Use req.validated (Zod-validated) instead of req.body
    const { acceptedBonusTerms } = req.validated;
    if (!acceptedBonusTerms) {
      throw createError(400, 'T&C_REQUIRED', 'Bonus kullanım koşullarını kabul etmelisiniz');
    }

    // Noncustodial tenant: the bonus goes to the product module's rewardPayout hook
    // (services/rewardPayout.js) with its wagering terms; the module tracks the
    // wagering on its own play. A deposit-match promotion reads the first deposit
    // from the platform ledger, which such a tenant does not have: refused.
    const route = await resolveRewardRoute();
    const noncustodial = isNoncustodialRoute(route);
    const currency = noncustodial ? (await getActiveCurrency()).code : null;

    // V19a: claimedBy push, balance credit, ledger row and wagering record are
    // written in ONE transaction. Any failure (duplicate key, ledger or
    // wagering write) aborts all of them, so claimedBy never stays set without
    // the credit and the credit never stays without its wagering lock.
    const session = await mongoose.startSession();
    let result;
    try {
      result = await withTransactionRetry(session, async () => {
        // Read-only check first; the conditional $push below is the LAST write
        // so the hot promotion document is locked as briefly as possible when
        // many users claim the same promotion at once.
        // Tenant scope: a promotion of another tenant must look absent (404),
        // never forbidden (spec §9 G-3).
        const tenantId = scopeTenantId(req);
        const promoFilter = { _id: req.params.id, isActive: true };
        if (tenantId) promoFilter.tenantId = tenantId;
        const claimed = await Promotion.findOne(promoFilter).session(session);
        if (!claimed) throw createError(404, 'NOT_FOUND', 'Promosyon bulunamadı');
        if (claimed.claimedBy.some((id) => String(id) === String(req.user.id))) {
          throw createError(409, 'ALREADY_CLAIMED', 'Bu promosyonu daha önce kullandınız');
        }

        // Durable key: an operator clearing claimedBy cannot re-open a second
        // credit. Checked before the credit for a clear error; createTransaction
        // also throws DUPLICATE_TRANSACTION in-transaction on a racing write.
        const idempotencyKey = `promo_claim_${claimed._id}_${req.user.id}`;
        const existingTx = await Transaction.findOne({ idempotencyKey }).session(session);
        if (existingTx) throw createError(409, 'ALREADY_CLAIMED', 'Bu promosyon zaten claim edilmiş');

        if (noncustodial && requiresDeposit(claimed)) {
          throw createError(409, 'DEPOSIT_MATCH_UNAVAILABLE', 'Deposit-match promotions are not available for this operator');
        }

        // Deposit-match promotions (welcome) pay a share of the first deposit,
        // capped at claimed.amount, and refuse the claim without a deposit
        // (DEPOSIT_REQUIRED). Other types credit their fixed amount.
        const { amount: bonusAmount, depositId } = await resolveClaimAmount(claimed, req.user.id, { session });

        // Wagering requirement oluştur
        const wageringMultiplier = claimed.wageringMultiplier || 35;
        const wageringRequired = parseFloat((bonusAmount * wageringMultiplier).toFixed(2));
        const deadline = claimed.deadlineDays
          ? new Date(Date.now() + claimed.deadlineDays * 24 * 60 * 60 * 1000)
          : null;

        // Model B (Kilitli Bakiye): bonus anında gerçek balance'a eklenir, hemen
        // oynanabilir olur. wageringRequired tamamlanana dek lockedAmount kadarı
        // çekilemez (bkz. wagering.js getLockedAmount/getSpendableBreakdown).
        const credited = await creditReward(route, {
          userId: req.user.id,
          amount: bonusAmount,
          currency,
          kind: 'promotion_bonus',
          idempotencyKey,
          source: { type: 'promotion', id: claimed._id },
          reason: `Promosyon: ${claimed.title}`,
          wagering: { multiplier: wageringMultiplier, required: wageringRequired, deadline, gameWeights: claimed.gameWeights || null },
          ...(depositId ? { metadata: { depositTransactionId: depositId } } : {}),
          ledger: { type: 'bonus', referenceId: claimed._id, note: `Promosyon: ${claimed.title}`, source: 'player' },
        }, { session });
        if (!credited) throw createError(404, 'USER_NOT_FOUND', 'Kullanıcı bulunamadı');
        const playerId = credited.mode === 'custodial' ? credited.doc._id : req.user.id;

        if (credited.mode === 'custodial') {
          await BonusWagering.create([{
            userId: playerId,
            promotionId: claimed._id,
            source: 'promotion',
            description: claimed.title,
            bonusAmount,
            wageringRequired,
            wageringProgress: 0,
            multiplier: wageringMultiplier,
            gameWeights: claimed.gameWeights || undefined,
            deadline,
            status: 'active',
            acceptedTermsAt: new Date(), // Phase A5 — bonus T&C consent
          }], { session });
        }

        // Atomic claim, last write: only one concurrent request of this user can
        // add userId to claimedBy; a loser aborts the whole transaction.
        const pushed = await Promotion.findOneAndUpdate(
          { _id: claimed._id, isActive: true, claimedBy: { $ne: req.user.id } },
          { $push: { claimedBy: req.user.id } },
          { new: true, session },
        );
        if (!pushed) {
          const now = await Promotion.findById(claimed._id).session(session);
          if (!now || !now.isActive) throw createError(404, 'NOT_FOUND', 'Promosyon bulunamadı');
          throw createError(409, 'ALREADY_CLAIMED', 'Bu promosyonu daha önce kullandınız');
        }

        return { userId: playerId, payoutId: credited.payoutId ?? null, bonusAmount, wageringRequired, wageringMultiplier, deadline };
      });
    } finally {
      await session.endSession();
    }
    const { bonusAmount, wageringRequired, wageringMultiplier, deadline } = result;

    if (result.payoutId) {
      // Delivered after the commit; a failure stays recorded and is retried (never lost, never paid twice).
      const [delivery] = await deliverRewardPayouts([result.payoutId]);
      return res.json({
        message: 'Bonus tanımlandı; çevrim tamamlanınca cüzdanınıza aktarılır',
        payout: { id: String(result.payoutId), status: delivery.status === 'paid' ? 'paid' : 'pending' },
        bonusAmount,
        wageringRequired,
        wageringMultiplier,
        deadline,
      });
    }

    // After commit: bonusBalance is only a mirror of the locked amount (real
    // source: getLockedAmount, which runs its own expiry writes, so it stays
    // outside the transaction). Best-effort; the money is already committed.
    try {
      const { getLockedAmount } = await import('../services/wagering.js');
      await User.findByIdAndUpdate(result.userId, { bonusBalance: await getLockedAmount(result.userId) });
    } catch (e) {
      console.error('[promotions] bonusBalance mirror update failed:', e.message);
    }

    const updatedUser = await User.findById(result.userId);

    res.json({
      message: 'Bonus bakiyenize eklendi, hemen oynanabilir',
      balance: updatedUser.balance,
      bonusBalance: updatedUser.bonusBalance,
      bonusAmount,
      wageringRequired,
      wageringMultiplier,
      deadline,
    });
  } catch(e) { next(e); }
}

export async function myWagerings(req, res, next) {
  try {
    const wagerings = await BonusWagering.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(20);
    res.json({ wagerings });
  } catch(e) { next(e); }
}

export async function convert(req, res, next) {
  try {
    const { convertBonus } = await import('../services/wagering.js');
    // The wagering id comes from the URL: scope it to the tenant so a bonus of
    // another tenant looks absent (404), never convertible (spec §9 G-3).
    const wageringFilter = { _id: req.params.wid, userId: req.user.id };
    const wageringTenant = scopeTenantId(req);
    if (wageringTenant) wageringFilter.tenantId = wageringTenant;
    const wagering = await BonusWagering.findOne(wageringFilter).select('_id');
    if (!wagering) throw createError(404, 'NOT_FOUND', 'Bonus dönüşümü bulunamadı');

    const result = await convertBonus(req.params.wid, req.user.id);
    if (!result) throw createError(400, 'INVALID_STATE', 'Bu bonus dönüştürülemez (tamamlanmamış veya zaten dönüştürülmüş)');
    res.json({
      message: 'Bonus cash\'e çevrildi',
      convertedAmount: result.convertedAmount,
      newBalance: result.newBalance,
    });
  } catch(e) { next(e); }
}