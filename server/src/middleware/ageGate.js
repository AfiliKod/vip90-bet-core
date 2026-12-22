import User from '../models/User.js';
import { createError } from './error.js';
import { meetsMinimumAge } from '../compliance/rules.js';
import { loadPlatformDefault } from '../compliance/data.js';

/**
 * 18+ kapısı — para oynatılan her yolda ZORUNLU.
 *
 * Durum (2026-10-08, bu dosyadan önce): `User.ageConfirmedAt` ve
 * `User.ageVerifiedAt` alanları şemada VARDI ama HİÇBİR YERE YAZILMIYORDU
 * (kayıt yalnız `acceptedTermsAt`/`acceptedKvkkAt` yazıyor, `ageConfirmedAt`
 * sadece `users.js` içinde okunuyordu) ve hiçbir middleware bunu denetlemiyordu
 * — yani 18+ onayı yalnız istemcide bir kutu idi. Sert kapı hiçbir onay kaydı
 * olmayan mevcut oyuncuların tamamını kilitlememeli; bu yüzden kapı **onay
 * kapısı** olarak kuruldu: eksik kayıtta 403 + `AGE_CONFIRMATION_REQUIRED`
 * döner, istemci tek tıkla onay ekranını gösterir ve `POST /auth/age-confirm`
 * kaydı yazar. Doğum tarihi 18 yaş üstünü kanıtlıyorsa `ageVerifiedAt` de yazılır.
 *
 * `dateOfBirth` 18 yaş altını kanıtlıyorsa onay reddedilir (422).
 *
 * @param {Function} findUser - test için DI: (id) => lean kullanıcı
 */
export function enforceAgeGate({ findUser = (id) => User.findById(id).select('ageConfirmedAt ageVerifiedAt dateOfBirth').lean() } = {}) {
  return async function ageGate(req, res, next) {
    try {
      // Oturumsuz uçlar (ör. provider'ın imzalı /callback'i) bu kapıdan geçmez.
      // A request without `req.user` passes: the gate needs the player authenticated IN FRONT of it.
      // On the game mounts app.js does that for the launch routes (middleware/routeAuth.js); before
      // 2026-12-22 the mounted routers authenticated only inside and this gate never ran on a launch.
      if (!req.user?.id) return next();

      let user;
      try {
        user = await findUser(req.user.id);
      } catch {
        // Kullanıcı okunamıyorsa kapıyı AÇIK bırak: erişilemeyen bir kayıt
        // için oyuncu kilitlemek, kapının varlık sebebini (koruma) ihlal eder.
        return next();
      }
      if (!user) return next();
      if (hasAgeConsent(user)) return next();

      return next(createError(
        403,
        'AGE_CONFIRMATION_REQUIRED',
        'Casino oyunlarına erişmek için 18 yaşından büyük olduğunu onaylamalısın',
        { ageConfirmedAt: user.ageConfirmedAt ?? null, ageVerifiedAt: user.ageVerifiedAt ?? null },
      ));
    } catch (err) {
      next(err);
    }
  };
}

/** Kayıtlı bir yaş onayı var mı? (beyan veya doğum tarihi doğrulaması) */
export function hasAgeConsent(user) {
  if (!user) return false;
  return Boolean(user.ageVerifiedAt || user.ageConfirmedAt);
}

/**
 * Minimum-age check on a date of birth (null when unknown: the declaration is
 * enough). `minimumAge` comes from the compliance policy (T2.3); without one
 * the shipped platform default policy's value applies (18).
 */
export function isAdultDateOfBirth(dob, now = new Date(), minimumAge = loadPlatformDefault().rules.minimumAge) {
  return meetsMinimumAge(dob, minimumAge, now);
}