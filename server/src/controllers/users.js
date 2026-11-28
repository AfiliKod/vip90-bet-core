import User from '../models/User.js';
import Bet from '../models/Bet.js';
import Transaction from '../models/Transaction.js';
import CasinoRound from '../models/CasinoRound.js';
import BonusWagering from '../models/BonusWagering.js';
import CasinoSession from '../models/CasinoSession.js';
import { createError } from '../middleware/error.js';
import { invalidateTokenVersionCache } from '../middleware/auth.js';
import { sendActionMail } from '../services/systemMail.js';

const DATA_EXPORT_CATEGORIES = [
  'Hesap bilgileri (kullanıcı adı, e-posta, kayıt tarihi)',
  'Bahis geçmişi (tüm spor bahisleri)',
  'Casino oyun geçmişi (Igames turları)',
  'Bonus ve çevrim geçmişi',
  'Para yatırma/çekme işlemleri',
  'Banka talepleri (deposit/withdraw)',
  'Kripto işlemleri',
  'Oturum logları (son 30 gün)',
  'Cihaz ve IP bilgileri',
  'Consent kayıtları (ToS, KVKK, 18+)',
];

export async function getMe(req, res, next) {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error:{code:'NOT_FOUND',message:'Kullanıcı bulunamadı'} });

    const obj = user.toSafeObject();

    // Aktif Igames oturumu varsa Igames'taki bakiyeyi ek bilgi olarak ekle
    // A closing igames session (V19b) still holds the player's casino money.
    // F3: a stray_deposit session (a refunded launch whose late deposit is
    // being recovered) holds no player money: its transfer was refunded.
    const activeSession = await CasinoSession.findOne({
      userId: user._id, status: { $in: ['active', 'closing'] }, reconciliationReason: { $ne: 'stray_deposit' },
    });
    if (activeSession) {
      const roundAgg = await CasinoRound.aggregate([
        { $match: { userId: user._id, provider: 'igames', createdAt: { $gte: activeSession.transferredAt } } },
        { $group: { _id: null, net: { $sum: '$net' } } },
      ]);
      const netChange = roundAgg[0]?.net || 0;
      obj.activeIgamesBalance = Math.max(0, activeSession.initialBalance + netChange);
    }

    res.json({ user: obj });
  } catch(e) { next(e); }
}

export async function getMyBets(req, res, next) {
  try {
    const { status, page=1, limit=20 } = req.query;
    const filter = { userId: req.user.id };
    if (status) filter.status = String(status);
    const skip = (+page - 1) * +limit;
    const [bets, total] = await Promise.all([
      Bet.find(filter).sort({ createdAt:-1 }).limit(+limit).skip(skip),
      Bet.countDocuments(filter),
    ]);
    res.json({ bets, total, page: +page, limit: +limit });
  } catch(e) { next(e); }
}

export async function getMyTransactions(req, res, next) {
  try {
    const { page=1, limit=50 } = req.query;
    const skip = (+page - 1) * +limit;
    const [transactions, total] = await Promise.all([
      Transaction.find({ userId: req.user.id }).sort({ createdAt:-1 }).limit(+limit).skip(skip),
      Transaction.countDocuments({ userId: req.user.id }),
    ]);
    res.json({ transactions, total, page: +page, limit: +limit });
  } catch(e) { next(e); }
}

export async function getPreferences(req, res, next) {
  try {
    const user = await User.findById(req.user.id).select('preferences');
    res.json({ preferences: user.preferences ?? {} });
  } catch(e) { next(e); }
}

export async function updatePreferences(req, res, next) {
  try {
    const allowed = ['avatarColor','favoriteSports','accentColor','oddsFormat','language','notifyLive','notifyOddsChange','defaultStake'];
    const updates = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) updates[`preferences.${key}`] = req.body[key];
    }
    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true }).select('preferences');
    res.json({ preferences: user.preferences });
  } catch(e) { next(e); }
}

export async function getFavorites(req, res, next) {
  try {
    const user = await User.findById(req.user.id).select('favoriteGames');
    res.json({ favorites: user.favoriteGames ?? [] });
  } catch(e) { next(e); }
}

export async function toggleFavorite(req, res, next) {
  try {
    const { gameId, kind } = req.validated;
    const user = await User.findById(req.user.id).select('favoriteGames');
    const exists = user.favoriteGames.some(f => f.gameId === gameId && f.kind === kind);
    if (exists) {
      user.favoriteGames = user.favoriteGames.filter(f => !(f.gameId === gameId && f.kind === kind));
    } else {
      user.favoriteGames.push({ gameId, kind });
    }
    await user.save();
    res.json({ favorites: user.favoriteGames });
  } catch(e) { next(e); }
}

export async function getRecentlyPlayed(req, res, next) {
  try {
    const user = await User.findById(req.user.id).select('recentlyPlayed');
    res.json({ recentlyPlayed: user.recentlyPlayed ?? [] });
  } catch(e) { next(e); }
}

export async function recordRecentlyPlayed(req, res, next) {
  try {
    const { gameId, kind } = req.validated;
    // Aynı oyun zaten dizide varsa çıkar, en başa (en yeni) tekrar ekle,
    // sonra son 20 ile sınırla — dedupe + en-yeni-üstte tek atomik yazım.
    await User.findByIdAndUpdate(req.user.id, {
      $pull: { recentlyPlayed: { gameId, kind } },
    });
    const user = await User.findByIdAndUpdate(
      req.user.id,
      { $push: { recentlyPlayed: { $each: [{ gameId, kind, playedAt: new Date() }], $position: 0, $slice: 20 } } },
      { new: true },
    ).select('recentlyPlayed');
    res.json({ recentlyPlayed: user.recentlyPlayed });
  } catch(e) { next(e); }
}

export async function updatePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.validated;
    const user = await User.findById(req.user.id).select('+password');
    const ok = await user.comparePassword(currentPassword);
    if (!ok) return next(createError(400, 'WRONG_PASSWORD', 'Mevcut şifre yanlış'));
    user.password = newPassword;
    user.passwordChangedAt = new Date();
    // Withdrawal cooldown: 24 saat (Phase B17)
    user.withdrawalLockUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
    // Eski token'ları revoke
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    invalidateTokenVersionCache(user._id); // revoke'un 30sn önbellek gecikmesi olmadan anında etkili olması için
    // Güvenlik bildirimi — panelde bir şablon tanımlanmışsa gönderilir.
    sendActionMail('user.passwordChanged', { user, vars: { changedAt: user.passwordChangedAt.toISOString() } }).catch(() => {});
    res.json({ message: 'Şifre güncellendi. 24 saat withdrawal kilidi aktif.' });
  } catch(e) { next(e); }
}

export async function updateEmail(req, res, next) {
  try {
    const { password, newEmail } = req.validated;
    const user = await User.findById(req.user.id).select('+password');
    const ok = await user.comparePassword(password);
    if (!ok) return next(createError(400, 'WRONG_PASSWORD', 'Şifre yanlış'));
    const exists = await User.findOne({ email: newEmail.toLowerCase(), _id: { $ne: user._id } });
    if (exists) return next(createError(400, 'EMAIL_TAKEN', 'Bu e-posta kullanımda'));
    user.email = newEmail.toLowerCase();
    user.emailVerified = false; // Yeniden doğrulama gerek
    user.passwordChangedAt = new Date();
    user.withdrawalLockUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    invalidateTokenVersionCache(user._id); // revoke'un 30sn önbellek gecikmesi olmadan anında etkili olması için
    res.json({ message: 'E-posta güncellendi. Yeniden doğrulama gerekli.' });
  } catch(e) {
    next(e?.code === 11000 && e.keyPattern?.email
      ? createError(400, 'EMAIL_TAKEN', 'Bu e-posta kullanımda') : e);
  }
}

// ─── KVKK md.11 — Self-service data export (Phase D5) ────────────
export async function exportMyData(req, res, next) {
  try {
    // Phase A6 — password doğrulaması (validated middleware)
    // Note: dataExportRequestSchema uses body, not query
    const { password } = req.body;
    const user = await User.findById(req.user.id).select('+password');
    const ok = await user.comparePassword(password);
    if (!ok) return next(createError(400, 'WRONG_PASSWORD', 'Şifre yanlış'));

    const userId = req.user.id;
    const [bets, transactions, casinoRounds, bonusWagerings, casinoSessions] = await Promise.all([
      Bet.find({ userId }).select('-raw').lean(),
      Transaction.find({ userId }).lean(),
      CasinoRound.find({ userId }).lean(),
      BonusWagering.find({ userId }).lean(),
      CasinoSession.find({ userId }).lean(),
    ]);

    const exportData = {
      generatedAt: new Date().toISOString(),
      categories: DATA_EXPORT_CATEGORIES,
      account: {
        username: user.username,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
        preferences: user.preferences,
        consent: {
          acceptedTermsAt: user.acceptedTermsAt,
          acceptedKvkkAt: user.acceptedKvkkAt,
          ageConfirmedAt: user.ageConfirmedAt,
          consentVersion: user.consentVersion,
        },
      },
      bets,
      transactions,
      casinoRounds,
      bonusWagerings,
      casinoSessions,
      counts: {
        bets: bets.length,
        transactions: transactions.length,
        casinoRounds: casinoRounds.length,
        bonusWagerings: bonusWagerings.length,
        casinoSessions: casinoSessions.length,
      },
    };

    res.set('Content-Type', 'application/json');
    res.set('Content-Disposition', `attachment; filename="data-export-${user.username}-${Date.now()}.json"`);
    res.json(exportData);
  } catch(e) { next(e); }
}

// ─── Account deletion (Phase D5 — 30 gün grace) ────────────────────
export async function requestAccountDeletion(req, res, next) {
  try {
    const { password } = req.body;
    const user = await User.findById(req.user.id).select('+password');
    const ok = await user.comparePassword(password);
    if (!ok) return next(createError(400, 'WRONG_PASSWORD', 'Şifre yanlış'));
    if (user.deletionRequestedAt) return next(createError(400, 'ALREADY_PENDING', 'Silme talebi zaten beklemede'));
    user.deletionRequestedAt = new Date();
    user.scheduledDeletionAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await user.save();
    res.json({
      message: 'Hesap silme talebi alındı. 30 gün içinde hesabınız silinecek. Bu süre içinde "Silme İptali" yapabilirsiniz.',
      scheduledDeletionAt: user.scheduledDeletionAt,
    });
  } catch(e) { next(e); }
}

export async function cancelAccountDeletion(req, res, next) {
  try {
    const user = await User.findById(req.user.id);
    if (!user.deletionRequestedAt) return next(createError(400, 'NOT_PENDING', 'Bekleyen silme talebi yok'));
    user.deletionRequestedAt = null;
    user.scheduledDeletionAt = null;
    await user.save();
    res.json({ message: 'Hesap silme talebi iptal edildi.' });
  } catch(e) { next(e); }
}

// ─── Responsible gambling limits (Phase D4) ───────────────────────
export async function getLimits(req, res, next) {
  try {
    const user = await User.findById(req.user.id).select('responsibleLimits');
    res.json({ limits: user.responsibleLimits ?? {} });
  } catch(e) { next(e); }
}

export async function updateLimits(req, res, next) {
  try {
    const allowed = ['depositDaily', 'depositWeekly', 'depositMonthly', 'sessionTimeoutMin', 'selfExclusionUntil'];
    const updates = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        updates[`responsibleLimits.${key}`] = req.body[key];
      }
    }
    const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true }).select('responsibleLimits');
    res.json({ limits: user.responsibleLimits });
  } catch(e) { next(e); }
}
