import User from '../models/User.js';
import { createError } from './error.js';
import { getModuleUsability } from '../services/licensing/index.js';
import { kycConfig } from '../config/kyc.js';
import { evaluatePolicy } from '../compliance/rules.js';
import { currentComplianceTenantId, logDecision, resolvePolicy as resolveCompliancePolicy } from '../compliance/service.js';

/**
 * Para ÇEKME başlatmadan önce onaylı KYC şartı.
 *
 * Kapı şu durumlarda uygulanır ya da uygulanmaz (2026-10-12, operatör
 * politikası açıkça tanımlandı):
 *
 *   modül kapalı (operatör seçimi)              → kapı yok
 *   modül açık + "KYC aktif" anahtarı kapalı     → kapı yok (oyuncu başvuru
 *                                                  yapamıyorken çekimi
 *                                                  kilitlemek anlamsız)
 *   modül açık + lisanslı + KYC aktif           → onaylı KYC şart, yoksa
 *                                                  403 KYC_REQUIRED
 *   modül/lisans durumu okunamadı ya da
 *   modül açık ama lisansı geçersiz             → KYC_FAILURE_POLICY:
 *       'block' (varsayılan) → 503 KYC_CHECK_UNAVAILABLE, çekim durur
 *       'allow'              → çekim KYC'siz geçer, uyarı log'lanır
 *
 * Önceden bu son durumda kapı sessizce açılıyordu (lisans kesintisi ya da
 * okunamayan ayar, KYC'siz çekime izin veriyordu). Kullanıcı kaydı
 * okunamazsa hata yukarı gider (500; çekim zaten yapılamaz).
 * Yatırma ve oyun bu kapıdan geçmez.
 */
export function requireKycForWithdrawal(deps = {}) {
  return async function kycGate(req, res, next) {
    try {
      const userId = req.user?.id;
      if (!userId) return next();
      await assertKycForWithdrawal(userId, deps);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Kapının kendisi (V8): middleware'siz yollar (ör. sohbet bahşişi, socket)
 * aynı kuralı buradan uygular. Geçerse döner, geçmezse yukarıdaki hatayı atar.
 */
export async function assertKycForWithdrawal(userId, deps = {}) {
  return assertKycForAction('withdraw', userId, deps);
}

/**
 * KYC gate driven by the compliance policy (T2.3, ADR D6). The effective
 * policy's `kycRequiredFor` says which actions need approved KYC; the platform
 * default lists only `withdraw` (the behaviour before the resolver). If the
 * policy cannot be read the gate stays closed: KYC counts as required. The
 * decision is logged with its policy versions in the tenant's decision log.
 *
 * The module / switch / failure-policy logic (table above) is unchanged.
 */
export async function assertKycForAction(action, userId, {
  getUsability = getModuleUsability,
  getConfig = (key) => kycConfig.get(key),
  findUser = (id) => User.findById(id).select('kycStatus kycVerified').lean(),
  log = (msg) => console.warn(msg),
  resolvePolicy = () => resolveCompliancePolicy({ tenantId: currentComplianceTenantId() }),
  recordDecision = logDecision,
} = {}) {
  let policy = null;
  try { policy = await resolvePolicy(); } catch { policy = null; }
  if (policy && !policy.rules.kycRequiredFor.includes(action)) return;

  const kyc = await kycState(userId, { getUsability, getConfig, findUser, log });

  if (policy) {
    const decision = evaluatePolicy(policy, action, { kyc: kyc.state });
    await recordDecision(decision, { tenantId: policy.tenantId, subjectId: userId, source: `kyc.${action}` });
  }
  if (kyc.state !== 'missing') return;

  throw createError(
    403,
    'KYC_REQUIRED',
    action === 'withdraw'
      ? 'Para çekmek için kimlik doğrulaması (KYC) gerekiyor'
      : 'Bu işlem için kimlik doğrulaması (KYC) gerekiyor',
    { kycStatus: kyc.kycStatus },
  );
}

/**
 * Whether KYC is operated on this install, and the player's state:
 *   { state: 'not_enforced' }                 module off / "KYC enabled" off /
 *                                             KYC_FAILURE_POLICY=allow
 *   { state: 'approved' | 'missing', kycStatus }
 * Throws 503 KYC_CHECK_UNAVAILABLE when the state cannot be checked and the
 * failure policy is block.
 */
export async function kycState(userId, {
  getUsability = getModuleUsability,
  getConfig = (key) => kycConfig.get(key),
  findUser = (id) => User.findById(id).select('kycStatus kycVerified').lean(),
  log = (msg) => console.warn(msg),
} = {}) {
  const usability = await getUsability('kyc-verification').catch(() => 'unknown');
  if (usability === 'disabled') return { state: 'not_enforced' };

  if (usability !== 'usable') {
    const policy = (await getConfig('KYC_FAILURE_POLICY').catch(() => null)) === 'allow' ? 'allow' : 'block';
    if (policy === 'allow') {
      log(`[kycGate] KYC durumu denetlenemedi (${usability}); KYC_FAILURE_POLICY=allow → çekim KYC'siz geçti, userId=${userId}`);
      return { state: 'not_enforced' };
    }
    throw createError(
      503,
      'KYC_CHECK_UNAVAILABLE',
      'Kimlik doğrulama durumu şu an denetlenemiyor; çekimler geçici olarak durduruldu',
      { reason: usability },
    );
  }

  // "KYC aktif" kapalıysa oyuncu başvuru yapamaz; çekimi de kilitleme.
  if ((await getConfig('KYC_ENABLED').catch(() => 'true')) === 'false') return { state: 'not_enforced' };

  const user = await findUser(userId);
  if (user?.kycVerified && user?.kycStatus === 'approved') return { state: 'approved', kycStatus: 'approved' };
  return { state: 'missing', kycStatus: user?.kycStatus || 'not_started' };
}
