import { Router } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { requireAuth, requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { createError } from '../middleware/error.js';
import { assertNoOpenIgamesSession } from '../services/igamesSessionGuard.js';
import { requirePermission } from '../services/permissions.js';
import { validate } from '../middleware/validate.js';
import { enforceResponsibleGaming } from '../middleware/responsibleGaming.js';
import { enforceRiskCheck } from '../middleware/risk.js';
import { requireKycForWithdrawal } from '../middleware/kycGate.js';
import { withdrawRequestSchema } from '../validators/crypto.js';
import User from '../models/User.js';
import CryptoDeposit from '../models/CryptoDeposit.js';
import { deriveDepositAddress, fetchIncomingUSDT, getHotWalletBalance } from '../services/cryptoService.js';
import { sendWithdrawal } from '../services/cryptoWithdrawal.js';
import { getSpendableBreakdown } from '../services/wagering.js';
import { formatMoney } from '../currency/index.js';
import { CRYPTO_SETTINGS, shouldAutoCredit, shouldAutoProcessWithdraw } from '../config/crypto.js';
import { updateDailyStats } from '../services/responsibleGaming.js';
import { createTransaction, adjustBalance } from '../services/ledger.js';
import { withTransactionRetry } from '../utils/transactionRetry.js';
import { hydrateCryptoSettings, nextDepositIndex } from '../services/cryptoSettings.js';
import { getWalletScreeningGuard } from '../compliance/screening/guard.js';
import { addressKind } from '../compliance/screening/address.js';

const r = Router();
r.use(requireAuth);

// Deposit index per user (HD wallet). Index 0 is the hot wallet; users start at 1.
// The atomic counter (services/cryptoSettings.js) never repeats an index, and the
// conditional update keeps an already assigned index if two requests race.
export async function assignDepositIndex(user) {
  if (user.cryptoDepositIndex !== null && user.cryptoDepositIndex !== undefined) {
    return user.cryptoDepositIndex;
  }
  const nextIndex = await nextDepositIndex();
  const updated = await User.findOneAndUpdate(
    { _id: user._id, cryptoDepositIndex: null },
    { $set: { cryptoDepositIndex: nextIndex } },
    { new: true, projection: { cryptoDepositIndex: 1 } },
  ).lean();
  if (updated) return updated.cryptoDepositIndex;
  const current = await User.findById(user._id).select('cryptoDepositIndex').lean();
  return current?.cryptoDepositIndex;
}

// ── GET /api/crypto/deposit-address ──────────────────────────────────────────
r.get('/deposit-address', async (req, res, next) => {
  try {
    if (!process.env.CRYPTO_SEED_PHRASE) {
      return res.status(503).json({ error: 'Kripto ödemesi henüz aktif değil' });
    }
    const user  = await User.findById(req.user.id);
    const index = await assignDepositIndex(user);
    const address = deriveDepositAddress(index);
    res.json({ address, network: 'TRC20', token: 'USDT' });
  } catch (e) { next(e); }
});

// ── POST /api/crypto/check-deposit ───────────────────────────────────────────
// Otomatik yatırma: $100 altı otomatik hesaba eklenir, $100+ admin onayı bekler
r.post('/check-deposit', enforceRiskCheck('deposit'), async (req, res, next) => {
  try {
    await hydrateCryptoSettings(); // TTL-gated, never throws: admin limit changes reach every instance
    if (!process.env.CRYPTO_SEED_PHRASE) {
      return res.status(503).json({ error: 'Kripto ödemesi henüz aktif değil' });
    }
    const user = await User.findById(req.user.id);
    if (!user) return next(createError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı'));

    // Self-exclusion / cool-off / account-restricted check (amount unknown yet)
    const { checkPlayerEligibility } = await import('../services/responsibleGaming.js');
    const eligibility = await checkPlayerEligibility(req.user.id, 'deposit', { amount: 0 });
    if (eligibility === 'BLOCK') {
      return next(createError(403, 'ACCOUNT_RESTRICTED', 'Hesabınız sorumlu oyun nedeniyle kısıtlıdır'));
    }

    if (user.cryptoDepositIndex === null || user.cryptoDepositIndex === undefined) {
      return res.json({ credited: [], pendingApproval: [], newBalance: user.balance });
    }

    const address  = deriveDepositAddress(user.cryptoDepositIndex);
    const txList   = await fetchIncomingUSDT(address);
    const rate     = CRYPTO_SETTINGS.usdtTryRate;
    const credited = [];
    const pendingApproval = [];
    const screeningHeld = [];

    // Wallet screening of each new deposit's source address (policy `walletScreening`). The money is
    // already on chain, so a screened-out source is not refused but held: recorded, never credited.
    // A provider that cannot answer (enforce) stops the whole check with 503 before anything is
    // credited; the same transactions are looked at again on the next check.
    const newTxs = [];
    for (const tx of txList) {
      if (await CryptoDeposit.findOne({ txHash: tx.transaction_id })) continue;
      newTxs.push(tx);
    }
    const held = new Set();
    const guard = getWalletScreeningGuard();
    for (const tx of newTxs) {
      if (!addressKind(tx.from)) {
        // No screenable source: held whenever screening is on (enforce), logged in report mode.
        const out = await guard.check({ address: null, action: 'deposit', userId: user._id, unscreenable: true });
        if (!out.allow) held.add(tx.transaction_id);
        continue;
      }
      const out = await guard.check({ address: tx.from, action: 'deposit', userId: user._id });
      if (out.allow) continue;
      if (out.outcome === 'unavailable') return next(createError(503, 'SCREENING_UNAVAILABLE', 'wallet screening is temporarily unavailable'));
      held.add(tx.transaction_id);
    }

    for (const tx of newTxs) {
      const txHash = tx.transaction_id;

      const usdtRaw    = Number(tx.value);
      const usdtAmount = usdtRaw / 1_000_000;
      const tryAmount  = +(usdtAmount * rate).toFixed(2);

      if (tryAmount <= 0) continue;

      if (held.has(txHash)) {
        try {
          await CryptoDeposit.create({
            userId: user._id,
            txHash,
            fromAddress: tx.from || '',
            toAddress: address,
            usdtAmount,
            creditedTRY: tryAmount,
            status: 'screening_held',
            creditedAt: null,
          });
          screeningHeld.push({ txHash, usdtAmount });
          console.warn(`[crypto] ${user._id} → HELD by wallet screening: ${usdtAmount} USDT (tx:${txHash.slice(0, 12)})`);
        } catch (e) {
          if (e?.code !== 11000) console.error('[crypto] held deposit could not be recorded:', txHash, e.message);
        }
        continue;
      }

      const autoCredit = shouldAutoCredit(usdtAmount);

      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        const fresh     = await User.findById(user._id).session(session);
        const balBefore = fresh.balance;

        if (autoCredit) {
          // Otomatik hesaba ekle (atomik; aynı txHash'in ikinci kez işlenmesini
          // CryptoDeposit.txHash tekilliği ve işlem içi defter koruması engeller)
          const adjusted = await adjustBalance(fresh._id, tryAmount, { session });
          fresh.balance = adjusted.balanceAfter;

          const [dep] = await CryptoDeposit.create([{
            userId: fresh._id,
            txHash,
            fromAddress: tx.from,
            toAddress: address,
            usdtAmount,
            creditedTRY: tryAmount,
            status: 'credited',
            creditedAt: new Date(),
          }], { session });

          await createTransaction({
            userId: fresh._id,
            type: 'crypto_deposit',
            amount: tryAmount,
            balanceBefore: balBefore,
            balanceAfter: fresh.balance,
            note: `USDT TRC20 ${usdtAmount.toFixed(2)} USDT (tx: ${txHash.slice(0, 12)}...)`,
            status: 'completed',
            cryptoDepositId: dep._id,
            idempotencyKey: `crypto_deposit_${txHash}`,
            source: 'system',
          }, { session });

          await session.commitTransaction();
          user.balance = fresh.balance;
          await updateDailyStats(fresh._id, 'deposit', tryAmount).catch((e) => {
            console.error('[RG] updateDailyStats (crypto deposit) failed:', e.message);
          });
          credited.push({ txHash, usdtAmount, tryAmount });
          console.log(`[crypto] ${fresh._id} → +${await formatMoney(tryAmount)} (${usdtAmount} USDT, tx:${txHash.slice(0,12)})`);
        } else {
          // Admin onayına gönder
          const [dep] = await CryptoDeposit.create([{
            userId: fresh._id,
            txHash,
            fromAddress: tx.from,
            toAddress: address,
            usdtAmount,
            creditedTRY: tryAmount,
            status: 'pending_approval',
            creditedAt: null,
          }], { session });

          await createTransaction({
            userId: fresh._id,
            type: 'crypto_deposit',
            amount: tryAmount,
            balanceBefore: balBefore,
            balanceAfter: balBefore,
            note: `Bekleyen yatırma: ${usdtAmount.toFixed(2)} USDT (tx: ${txHash.slice(0, 12)}...) — Admin onayı bekliyor`,
            status: 'pending',
            cryptoDepositId: dep._id,
            idempotencyKey: `crypto_deposit_pending_${txHash}`,
            source: 'system',
          }, { session });

          await session.commitTransaction();
          pendingApproval.push({ txHash, usdtAmount, tryAmount });
          console.log(`[crypto] ${fresh._id} → BEKLEYEN: ${usdtAmount} USDT (tx:${txHash.slice(0,12)}) — Admin onayı bekliyor`);
        }
      } catch (e) {
        await session.abortTransaction();
        console.error('[crypto] TX processing error:', txHash, e.message);
      } finally {
        session.endSession();
      }
    }

    res.json({ credited, pendingApproval, ...(screeningHeld.length ? { screeningHeld } : {}), newBalance: user.balance });
  } catch (e) { next(e); }
});

// ── POST /api/crypto/withdraw-request ────────────────────────────────────────
// Çekim: withdrawable bakiye kontrolü + hot wallet transfer
r.post('/withdraw-request', requireKycForWithdrawal(), enforceRiskCheck('withdraw'), enforceResponsibleGaming('withdraw'), validate(withdrawRequestSchema), async (req, res, next) => {
  try {
    await assertNoOpenIgamesSession(req.user.id);
    await hydrateCryptoSettings(); // TTL-gated, never throws
    const { address, usdtAmount, confirmForfeit } = req.validated;
    if (usdtAmount < CRYPTO_SETTINGS.minWithdraw) {
      return res.status(400).json({ error: `Miktar minimum ${CRYPTO_SETTINGS.minWithdraw} USDT olmalı` });
    }
    if (!/^T[A-Za-z0-9]{33}$/.test(address)) {
      return res.status(400).json({ error: 'Geçersiz TRC20 adresi' });
    }

    // Wallet screening of the destination (policy `walletScreening`): enforce refuses with
    // 403 SCREENING_DENIED, or 503 SCREENING_UNAVAILABLE when the provider cannot answer.
    await getWalletScreeningGuard().assert({ address, action: 'withdraw', userId: req.user.id });

    const rate      = CRYPTO_SETTINGS.usdtTryRate;
    const tryNeeded = +(usdtAmount * rate).toFixed(2);

    // 1. Withdrawable bakiye kontrolü
    const breakdown = await getSpendableBreakdown(req.user.id);
    if (breakdown.withdrawable < tryNeeded) {
      // Aktif bonus varsa forfeit onayı iste
      if (breakdown.locked > 0 && !confirmForfeit) {
        const { previewForfeitAmount } = await import('../services/wagering.js');
        const forfeitPreview = await previewForfeitAmount(req.user.id);
        const predictedWithdrawable = Math.max(0, parseFloat((breakdown.balance - forfeitPreview).toFixed(2)));
        return res.status(409).json({
          error: 'ACTIVE_BONUS_LOCK',
          locked: breakdown.locked,
          withdrawable: breakdown.withdrawable,
          predictedWithdrawable,
          message: `${await formatMoney(breakdown.locked)} bonus kilitli. Forfeit ederseniz ${await formatMoney(predictedWithdrawable)} çekebilirsiniz. Devam etmek için confirmForfeit: true gönderin.`,
        });
      }
      return res.status(400).json({
        error: 'Yetersiz bakiye',
        balance: breakdown.balance,
        locked: breakdown.locked,
        withdrawable: breakdown.withdrawable,
      });
    }

    // 2. Bonus forfeit gerekli mi?
    if (breakdown.locked > 0 && confirmForfeit) {
      const { forfeitActiveWagerings } = await import('../services/wagering.js');
      await forfeitActiveWagerings(req.user.id);
    }

    // 3. Hot wallet bakiyesini kontrol et
    const hotWallet = await getHotWalletBalance();
    if (hotWallet.usdt < usdtAmount) {
      return res.status(503).json({
        error: 'Hot wallet bakiyesi yetersiz',
        hotWalletBalance: hotWallet.usdt,
        requested: usdtAmount,
      });
    }

    // 4. Bakiyeyi düş (yeterlilik koşullu, atomik) + kaydı yaz → commit.
    //    USDT ancak commit'ten SONRA gönderilir (2026-10-12). Önceden transfer
    //    işlemin İÇİNDE yapılıyordu: commit çakışmayla geri alınırsa oyuncu
    //    USDT'yi alıyor, bakiyesi de geri geliyordu; ayrıca işlem içinde
    //    bakiye yeniden denetlenmediği için eşzamanlı talepler bakiyeyi eksiye
    //    düşürebiliyordu.
    const autoProcess = shouldAutoProcessWithdraw(usdtAmount);
    const session = await mongoose.startSession();
    let reserved;
    try {
      reserved = await withTransactionRetry(session, async () => {
        const adjusted = await adjustBalance(req.user.id, -tryNeeded, { session, requireFunds: true });
        if (!adjusted) throw createError(400, 'INSUFFICIENT_BALANCE', 'Yetersiz bakiye');
        const { transaction } = await createTransaction({
          userId: req.user.id,
          type: 'crypto_withdraw',
          amount: -tryNeeded,
          balanceBefore: adjusted.balanceBefore,
          balanceAfter: adjusted.balanceAfter,
          note: autoProcess ? `${usdtAmount} USDT → ${address} — gönderiliyor` : `${usdtAmount} USDT → ${address} — Admin onayı bekliyor`,
          status: autoProcess ? 'processing' : 'pending',
          metadata: { toAddress: address, usdtAmount, rate, flow: autoProcess ? 'auto' : 'admin' },
          idempotencyKey: `crypto_withdraw_pending_${req.user.id}_${crypto.randomUUID()}`,
          source: 'player',
        }, { session });
        return { tx: transaction, balanceAfter: adjusted.balanceAfter };
      });
    } finally {
      await session.endSession();
    }

    if (!autoProcess) {
      res.json({
        newBalance: reserved.balanceAfter,
        autoProcessed: false,
        message: `${usdtAmount} USDT çekim talebiniz alındı — Admin onayı bekliyor`,
      });
      // Çekim talebi SMS'i — "admin onayı bekliyor" anı tetikleyicisidir
      // (banka çekimi aynı istekte tamamlanır; onay bekleyen tek akış budur).
      // Fire-and-forget; şablon/gateway/modül kapalıysa dispatch atlar.
      import('../services/smsTemplate.js')
        .then(({ dispatchSmsEvent }) => dispatchSmsEvent(
          'withdrawalRequested',
          null,
          { amount: usdtAmount, currency: 'USDT', method: 'crypto' },
          { userId: req.user.id },
        ))
        .catch(() => {});
      return;
    }

    // Otomatik: hot wallet'tan gönder. txID yayından önce kaydedilir; sonuç
    // belirsiz kalırsa uzlaştırma işi zincirden sorar (services/cryptoWithdrawal.js).
    const sent = await sendWithdrawal(reserved.tx._id);
    if (sent.outcome === 'not_sent') {
      const fresh = await User.findById(req.user.id).select('balance').lean();
      return res.status(500).json({ error: `Transfer başarısız: ${sent.error}`, newBalance: fresh?.balance });
    }
    if (sent.outcome === 'unknown') {
      console.error(`[crypto] withdraw yayın sonucu belirsiz: tx=${reserved.tx._id} chainTx=${sent.txId}`, sent.error);
      return res.status(502).json({ error: 'Transfer sonucu alınamadı; zincirden doğrulanıyor', newBalance: reserved.balanceAfter, txHash: sent.txId });
    }
    res.json({
      newBalance: reserved.balanceAfter,
      autoProcessed: true,
      txHash: sent.txId,
      status: 'processing',
      message: `${usdtAmount} USDT gönderildi; zincir onayı bekleniyor`,
    });
  } catch (e) { next(e); }
});

// ── GET /api/crypto/withdraw-preview ──────────────────────────────────────────
// Kullanıcının çekilebilir bakiyesini gösterir
r.get('/withdraw-preview', async (req, res, next) => {
  try {
    const breakdown = await getSpendableBreakdown(req.user.id);
    const hotWallet = await getHotWalletBalance();
    res.json({
      ...breakdown,
      hotWalletBalance: hotWallet.usdt,
      minWithdraw: CRYPTO_SETTINGS.minWithdraw,
    });
  } catch (e) { next(e); }
});

// ── GET /api/crypto/settings ─────────────────────────────────────────────────
// SECURITY FIX (H3): Admin-only endpoint
r.get('/settings', requireAdmin, requirePermission('admin:settings:read'), async (req, res, next) => {
  try {
    await hydrateCryptoSettings();
    res.json(CRYPTO_SETTINGS);
  } catch (e) { next(e); }
});

// ── GET /api/crypto/hot-wallet-balance ────────────────────────────────────────
// SECURITY FIX (H3): Admin-only endpoint
r.get('/hot-wallet-balance', requireAdmin, requirePermission('admin:settings:read'), async (req, res, next) => {
  try {
    const balance = await getHotWalletBalance();
    res.json(balance);
  } catch (e) {
    if (e.code === 'CRYPTO_WALLET_NOT_CONFIGURED') {
      return next(createError(503, 'CRYPTO_WALLET_NOT_CONFIGURED', 'Kripto cüzdanı yapılandırılmamış (CRYPTO_SEED_PHRASE / HOT_WALLET_PRIVATE_KEY)'));
    }
    next(e);
  }
});

export default r;
