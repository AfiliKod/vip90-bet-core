import { tenantFilter } from '../tenancy/tenantFilter.js';
import mongoose from 'mongoose';
import { broadcastAdminCounts } from '../services/adminCounts.js';
import { withTransactionRetry } from '../utils/transactionRetry.js';
import User from '../models/User.js';
import BankDepositRequest from '../models/BankDepositRequest.js';
import { createError } from '../middleware/error.js';
import { createTransaction, adjustBalance } from '../services/ledger.js';
import { updateDailyStats } from '../services/responsibleGaming.js';

export async function getMyRequests(req, res, next) {
  try {
    const { type, status, page=1, limit=20 } = req.query;
    const filter = { userId: req.user.id };
    if (type) filter.type = String(type);
    if (status) filter.status = String(status);
    const skip = (+page - 1) * +limit;
    const [requests, total] = await Promise.all([
      BankDepositRequest.find(filter).sort({ createdAt: -1 }).limit(+limit).skip(skip),
      BankDepositRequest.countDocuments(filter),
    ]);
    res.json({ requests, total, page: +page, limit: +limit });
  } catch (e) { next(e); }
}

/* ── Admin endpoints ──────────────────────────────────────────── */

export async function getAllPending(req, res, next) {
  try {
    const { type, page=1, limit=50 } = req.query;
    const filter = { status: 'pending' };
    if (type) filter.type = String(type);
    const skip = (+page - 1) * +limit;
    // Phase E11 — pagination added (KRİTİK fix — önceden NO LIMIT)
    const [requests, total] = await Promise.all([
      BankDepositRequest.find(filter)
        .populate('userId', 'username email balance')
        .sort({ createdAt: -1 })
        .limit(+limit).skip(skip),
      BankDepositRequest.countDocuments(filter),
    ]);
    res.json({ requests, total, page: +page, limit: +limit });
  } catch (e) { next(e); }
}

export async function approveDeposit(req, res, next) {
  const session = await mongoose.startSession();
  let recordRef;
  try {
    const safeUser = await withTransactionRetry(session, async () => {
      const filter = tenantFilter(req, { _id: req.params.id });
      const record = await BankDepositRequest.findOne(filter).session(session);
      if (!record) throw createError(404, 'NOT_FOUND', 'Talep bulunamadı');
      if (record.status !== 'pending') throw createError(409, 'ALREADY_PROCESSED', 'Talep zaten işlenmiş');

      recordRef = record;
      record.status = 'approved';
      record.approvedBy = req.user.id;
      record.approvedAt = new Date();
      await record.save({ session });

      // Çekim talebi oluşturulurken bakiye ayrılmıyor; onay anında bakiye
      // yetmiyorsa (oyuncu arada oynadı/başka talep onaylandı) onay reddedilir.
      // Önceden koşulsuz düşülüyor, bakiye eksiye inebiliyordu.
      const txAmount = record.type === 'deposit' ? record.amount : -record.amount;
      const adjusted = await adjustBalance(record.userId, txAmount, { session, requireFunds: true });
      if (!adjusted) {
        const exists = await User.exists({ _id: record.userId }).session(session);
        throw exists
          ? createError(409, 'INSUFFICIENT_BALANCE', 'Oyuncunun bakiyesi bu çekim için yetersiz')
          : createError(404, 'USER_NOT_FOUND', 'Kullanıcı bulunamadı');
      }
      const user = adjusted.doc;
      const { balanceBefore } = adjusted;

      const idempotencyKey = `bank_approve_${record._id}`;
      await createTransaction({
        userId: record.userId,
        type: record.type === 'deposit' ? 'deposit' : 'withdraw',
        amount: txAmount,
        balanceBefore,
        balanceAfter: user.balance,
        status: 'completed',
        note: `Banka ${record.type === 'deposit' ? 'yatırma' : 'çekme'} onaylandı`,
        createdBy: req.user.id,
        idempotencyKey,
        source: 'admin',
      }, { session });

      return user.toSafeObject();
    });
    if (safeUser && recordRef.type === 'deposit') {
      await updateDailyStats(recordRef.userId, 'deposit', recordRef.amount).catch((e) => {
        console.error('[RG] updateDailyStats (bank deposit) failed:', e.message);
      });
    }
    // Sayaç anında düşsün (sidebar rozeti + dashboard kuyruk kartı).
    broadcastAdminCounts();
    res.json({ message: 'Talep onaylandı ve bakiye güncellendi', user: safeUser });
  } catch (e) { next(e); }
  finally { session.endSession(); }
}

export async function rejectDeposit(req, res, next) {
  try {
    const { note } = req.body;
    const filter = tenantFilter(req, { _id: req.params.id, status: 'pending' });
    // Koşullu ve atomik: aynı anda gelen onay ile çakışırsa yalnız biri geçer
    // (önceden red, onaylanmış ve parası işlenmiş talebin durumunu ezebiliyordu).
    const record = await BankDepositRequest.findOneAndUpdate(
      filter,
      { $set: { status: 'rejected', adminNote: note || '', approvedBy: req.user.id, approvedAt: new Date() } },
      { new: true },
    );
    if (!record) {
      const existsFilter = tenantFilter(req, { _id: req.params.id });
      const exists = await BankDepositRequest.exists(existsFilter);
      throw exists ? createError(409, 'ALREADY_PROCESSED', 'Talep zaten işlenmiş') : createError(404, 'NOT_FOUND', 'Talep bulunamadı');
    }

    broadcastAdminCounts();
    res.json({ message: 'Talep reddedildi' });
  } catch (e) { next(e); }
}

// Keep existing route bindings stable while exposing the explicitly named
// handlers used by tenancy tests and integrations.
export { approveDeposit as approve, rejectDeposit as reject };
