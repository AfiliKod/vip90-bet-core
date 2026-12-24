import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';
import { defineTenantModel } from '../tenancy/models.js';
import { getTenancyMode } from '../config/tenancy.js';

// Read once when defining the model: autoIndex must never recreate global
// identity uniques after the multi-mode migration removes them (D3 / T2.1).
const singleMode = getTenancyMode() === 'single';
const globalUnique = singleMode ? { unique: true } : {};
const globalSparseUnique = singleMode ? { sparse: true, unique: true } : {};

const schema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  username: { type: String, required: true, ...globalUnique, minlength: 3 },
  email:    { type: String, required: true, ...globalUnique, lowercase: true },
  password: { type: String, required: true, select: false },
  role:     { type: String, enum: ['user','admin'], default: 'user' },
  // ─── Role-based access (O4) ──────────────────────────────────────
  roles: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Role' }], // additional roles beyond base role
  // V1 — sınırlı demo yönetici: role=admin kalır, yıkıcı işlemler
  // middleware/demoAdmin.js blockDemoAdmin ile engellenir.
  isDemoAdmin: { type: Boolean, default: false },
  isSeed: { type: Boolean, default: false, index: true },
  balance:  { type: Number, default: 0, min: 0 },
  bonusBalance: { type: Number, default: 0, min: 0 },
  // ─── Model B (Kilitli Bakiye) tek seferlik migration marker ───────
  // migrate-bonus-to-balance.mjs --commit çalıştıktan sonra set edilir.
  // İn-memory Set process yeniden başlatıldığında sıfırlandığı için,
  // çift-kredi'ye karşı asıl (kalıcı) koruma budur (bkz. #17 final review Finding 2).
  bonusModelBMigratedAt: { type: Date, default: null },
  // G5 (İP-3): stamped when this admin account is copied to StaffAccount.
  staffMigratedAt: { type: Date, default: null },
  preferences: {
    avatarColor:      { type: String,   default: '#7c3aed' },
    favoriteSports:   { type: [String], default: [] },
    // null = site temasını izle (operatörün Theme panelinden ayarladığı marka
    // rengi). Eskiden varsayılan 'cyan' idi — bu, operatörün gerçek marka
    // rengini (varsayılan yeşil, server/src/theme/registry.js) her kullanıcı
    // Ayarlar sayfasını her ziyaret ettiğinde sessizce eziyordu.
    accentColor:      { type: String,   default: null },
    oddsFormat:       { type: String,   default: 'decimal' },
    language:         { type: String,   default: 'tr' },
    notifyLive:       { type: Boolean,  default: true },
    notifyOddsChange: { type: Boolean,  default: false },
    defaultStake:     { type: Number,   default: 10, min: 1 },
  },
  isActive:    { type: Boolean, default: true },
  kycVerified: { type: Boolean, default: false },
  // ─── KYC (O5) ──────────────────────────────────────────────────────
  kycStatus: { type: String, enum: ['not_started', 'pending', 'under_review', 'approved', 'rejected', 'expired'], default: 'not_started' },
  kycSubmittedAt: { type: Date, default: null },
  kycApprovedAt: { type: Date, default: null },
  kycRejectedAt: { type: Date, default: null },
  kycRejectionReason: { type: String, default: '' },
  kycRequiredFor: [{ type: String }], // pages/features requiring KYC (withdrawal, high_stakes, etc.)
  kycProvider: { type: String, enum: ['manual', 'sumsub'], default: 'manual' },
  sumsubApplicantId: { type: String, default: null, sparse: true },
  referredBy:        { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  totalReferralEarnings: { type: Number, default: 0, min: 0 },
  cryptoDepositIndex: { type: Number, default: null },  // HD wallet index (atandıktan sonra değişmez)
  palaceUserCode:    { type: String, default: null },   // Igames Casino user_code (for provider callbacks)
  deletedAt:   { type: Date, default: null },
  // ─── Legal consent records (KVKK, Terms, 18+) ────────────────────
  acceptedTermsAt:  { type: Date, default: null },
  acceptedKvkkAt:   { type: Date, default: null },
  ageConfirmedAt:   { type: Date, default: null },
  consentVersion:   { type: String, default: null },
  // ─── Login tracking (Phase C5) ───────────────────────────────────
  lastLoginAt:      { type: Date, default: null },
  lastLoginIp:      { type: String, default: null },
  // ─── Token version (Phase B9 — JWT rotation) ──────────────────────
  tokenVersion:     { type: Number, default: 0 },
  // ─── Email verification (Phase D1) ────────────────────────────────
  emailVerified:    { type: Boolean, default: false },
  emailVerificationToken:  { type: String, default: null, select: false }, // SHA-256 hash (utils/tokenHash.js)
  emailVerificationExpires: { type: Date, default: null },
  // ─── Password reset (Phase D2) ────────────────────────────────────
  passwordResetToken:    { type: String, default: null, select: false }, // SHA-256 hash
  passwordResetExpires:  { type: Date, default: null },
  // ─── Responsible gambling limits (Phase D4) ───────────────────────
  responsibleLimits: {
    depositDaily:     { type: Number, default: null },
    depositWeekly:    { type: Number, default: null },
    depositMonthly:   { type: Number, default: null },
    lossDaily:        { type: Number, default: null },
    lossWeekly:       { type: Number, default: null },
    lossMonthly:      { type: Number, default: null },
    wagerDaily:       { type: Number, default: null },
    wagerWeekly:      { type: Number, default: null },
    wagerMonthly:     { type: Number, default: null },
    sessionTimeoutMin: { type: Number, default: null },
    selfExclusionUntil: { type: Date, default: null },
    coolOffUntil:     { type: Date, default: null },
    coolOffReason:    { type: String, default: '' },
  },
  // ─── Responsible gaming tracking (Phase 2C) ─────────────────────
  dailyStats: {
    deposits:    { type: Number, default: 0 },
    losses:      { type: Number, default: 0 },
    wagers:      { type: Number, default: 0 },
    lastUpdated: { type: Date, default: null },
  },
  weeklyStats: {
    deposits:    { type: Number, default: 0 },
    losses:      { type: Number, default: 0 },
    wagers:      { type: Number, default: 0 },
    weekStart:   { type: Date, default: null },
  },
  monthlyStats: {
    deposits:    { type: Number, default: 0 },
    losses:      { type: Number, default: 0 },
    wagers:      { type: Number, default: 0 },
    monthStart:  { type: Date, default: null },
  },
  // ─── Account restriction (Phase 2C) ─────────────────────────────
  accountRestricted: { type: Boolean, default: false },
  restrictionReason: { type: String, default: '' },
  restrictedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  restrictedAt: { type: Date, default: null },
  // ─── 18+ age gate (Phase D3) ──────────────────────────────────────
  dateOfBirth:      { type: Date, default: null },
  ageVerifiedAt:    { type: Date, default: null },
  // ─── Telefon (Slikair payment için gerekli) ──────────────────────
  phone:            { type: String, default: null },
  phoneVerified:    { type: Boolean, default: false },
  // ─── Account deletion grace (Phase D5 — KVKK md.11) ───────────────
  deletionRequestedAt: { type: Date, default: null },
  scheduledDeletionAt: { type: Date, default: null },
  // ─── Withdrawal cooldown (Phase B17) ──────────────────────────────
  passwordChangedAt: { type: Date, default: null },
  withdrawalLockUntil: { type: Date, default: null },
  // ─── 2FA / TOTP (Phase B6) ────────────────────────────────────────
  twoFactorEnabled:    { type: Boolean, default: false },
  twoFactorSecret:     { type: String, default: null, select: false },
  // Mixed: eski kayıtlar düz dizi, yenileri `enc:v1:` şifreli JSON string.
  // String'e çevirmek legacy dizilerde Mongoose cast hatası üretirdi; migration
  // hepsini şifreli string'e taşıyana kadar Mixed iki biçimi de okur.
  twoFactorBackupCodes: { type: mongoose.Schema.Types.Mixed, default: null, select: false },
  twoFactorVerifiedAt: { type: Date, default: null },
  // ─── VIP / XP (O1) ────────────────────────────────────────────────
  vipLevel: { type: mongoose.Schema.Types.ObjectId, ref: 'VipLevel', default: null },
  vipXp: { type: Number, default: 0, min: 0 },
  totalXpEarned: { type: Number, default: 0, min: 0 }, // lifetime XP for leaderboards
  // ─── Agent (O3) ──────────────────────────────────────────────────
  agentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', default: null }, // which agent owns this player
  isAgent: { type: Boolean, default: false }, // is this user an agent?
  // ─── Web3 / Wallet (P6) ──────────────────────────────────────────
  walletAddress: { type: String }, // EVM wallet address (lowercase) - no default, undefined when not set
  walletType: { type: String, enum: ['metamask', 'walletconnect', 'coinbase', 'injected', 'unknown'], default: null },
  walletConnectedAt: { type: Date, default: null },
  walletChainId: { type: Number, default: null }, // EVM chain ID (1=Ethereum, 56=BSC, 137=Polygon, etc.)
  // ─── Social Login (P5) ───────────────────────────────────────────
  googleId: { type: String, ...globalSparseUnique },
  googleEmail: { type: String },
  googleName: { type: String },
  googlePicture: { type: String },
  telegramId: { type: String, ...globalSparseUnique },
  telegramUsername: { type: String },
  telegramFirstName: { type: String },
  telegramLastName: { type: String },
  telegramPhoto: { type: String },
  // ─── Bot oyuncular (P3) ────────────────────────────────────────────
  // Botlar gerçek User kayıtlarıdır (isBot:true) — mevcut TÜM oyun
  // route'larını (Mines/Dice/...) hiçbir değişiklik yapmadan, kendi
  // gerçek matematikleriyle kullanabilsinler diye. Ayrı bir Bot
  // koleksiyonu (önceki tasarım) User'dan kopuktu, gerçek oyun mantığını
  // ikinci kez (ve bozuk şekilde) simüle ediyordu.
  isBot: { type: Boolean, default: false },
  botProfile: {
    botType: { type: String, enum: ['casual', 'aggressive', 'conservative', 'high_roller', 'bonus_hunter'], default: 'casual' },
    behavior: {
      betIntervalMinMs: { type: Number, default: 30000 },
      betIntervalMaxMs: { type: Number, default: 120000 },
      minBetPercent: { type: Number, default: 1 },
      maxBetPercent: { type: Number, default: 5 },
      riskLevel: { type: Number, default: 50, min: 0, max: 100 },
    },
    limits: {
      maxDailyLoss: { type: Number, default: 1000 },
      maxDailyBets: { type: Number, default: 100 },
      minBalanceToPlay: { type: Number, default: 10 },
    },
    stats: {
      totalBets: { type: Number, default: 0 },
      totalWagered: { type: Number, default: 0 },
      totalWon: { type: Number, default: 0 },
      lastActiveAt: { type: Date, default: null },
      dailyBetsSince: { type: Date, default: null }, // günlük limit sayacının başlangıcı
    },
    currentState: { type: String, enum: ['idle', 'playing', 'on_break', 'stopped'], default: 'idle' },
    nextActionAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // botu oluşturan admin
    notes: { type: String, default: '' },
  },
  // ─── Favoriler / Son Oynananlar ────────────────────────────────────
  // gameId: Igames için game_code, in-house için route path (örn. /games/crash).
  favoriteGames: [{
    _id: false,
    gameId: { type: String, required: true },
    kind:   { type: String, enum: ['igames', 'inhouse'], required: true },
    addedAt: { type: Date, default: Date.now },
  }],
  // En yeni en başta, controller içinde $slice ile son 20 ile sınırlanır.
  recentlyPlayed: [{
    _id: false,
    gameId: { type: String, required: true },
    kind:   { type: String, enum: ['igames', 'inhouse'], required: true },
    playedAt: { type: Date, default: Date.now },
  }],
}, { timestamps: true });

schema.index({ isBot: 1, 'botProfile.currentState': 1 });
schema.index({ isBot: 1, 'botProfile.nextActionAt': 1 });

// Multi-mode identity queries include tenantId and use the registered compounds.
if (singleMode) {
  // Unique index for walletAddress (only non-null values)
  schema.index({ walletAddress: 1 }, { unique: true, sparse: true });

  // Bir telefon numarası yalnızca bir hesapta kullanılabilir. phone default'u
  // null olduğu için sparse yetmez (null da indekslenir); yalnızca string
  // değerler benzersizliğe tabi.
  schema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });
}

// Indexes (Phase E1)
schema.index({ palaceUserCode: 1 }, { sparse: true });
schema.index({ deletedAt: 1 }, { sparse: true });
schema.index({ cryptoDepositIndex: 1 }, { sparse: true });
schema.index({ lastLoginAt: -1 });

registerTenantIndexes('User', [
  { keys: { tenantId: 1, username: 1 }, options: { unique: true, name: 'tenant_username_uniq' } },
  { keys: { tenantId: 1, email: 1 }, options: { unique: true, name: 'tenant_email_uniq' } },
  { keys: { tenantId: 1, walletAddress: 1 }, options: { unique: true, partialFilterExpression: { walletAddress: { $type: 'string' } }, name: 'tenant_walletAddress_uniq' } },
  { keys: { tenantId: 1, phone: 1 }, options: { unique: true, partialFilterExpression: { phone: { $type: 'string' } }, name: 'tenant_phone_uniq' } },
  { keys: { tenantId: 1, googleId: 1 }, options: { unique: true, partialFilterExpression: { googleId: { $type: 'string' } }, name: 'tenant_googleId_uniq' } },
  { keys: { tenantId: 1, telegramId: 1 }, options: { unique: true, partialFilterExpression: { telegramId: { $type: 'string' } }, name: 'tenant_telegramId_uniq' } },
  { keys: { tenantId: 1, palaceUserCode: 1 }, options: { unique: true, partialFilterExpression: { palaceUserCode: { $type: 'string' } }, name: 'tenant_palaceUserCode_uniq' } },
  { keys: { tenantId: 1, createdAt: -1 }, options: { name: 'tenant_createdAt' } },
  { keys: { tenantId: 1, lastLoginAt: -1 }, options: { name: 'tenant_lastLoginAt' } },
  { keys: { tenantId: 1, isBot: 1, 'botProfile.currentState': 1 }, options: { name: 'tenant_isBot_botProfile_currentState' } },
  { keys: { tenantId: 1, cryptoDepositIndex: 1 }, options: { name: 'tenant_cryptoDepositIndex' } },
]);

schema.pre('save', async function() {
  if (this.isModified('password')) this.password = await bcrypt.hash(this.password, 12);
});

schema.methods.comparePassword = function(p) { return bcrypt.compare(p, this.password); };

// select:false olan her yol (token hash'leri, 2FA sırrı/yedek kodları) ve password
// hiçbir koşulda dışarı çıkmaz.
schema.methods.toSafeObject = function() {
  const o = this.toObject();
  for (const [p, def] of Object.entries(this.schema.paths)) {
    if (def.options?.select === false) delete o[p];
  }
  delete o.password;
  return o;
};

export default defineTenantModel('User', schema);
