import rateLimit from 'express-rate-limit';
import { SharedRateLimitStore } from '../scale/rateLimitStore.js';
import { sharedStoreKind } from '../scale/sharedStore.js';

// Test mode check
const isTestMode = process.env.NODE_ENV === 'test' || process.env.E2E_TEST === 'true';

// Several app servers (REDIS_URL): the counters live in Redis, so a limit holds across instances (keyed as
// before: per IP and limiter). A Redis outage lets requests through (logged by the Redis client) rather than
// failing every request. Without REDIS_URL: express-rate-limit's in-process MemoryStore, as before.
export const limiterStore = (name, env = process.env) => (
  sharedStoreKind(env) === 'redis' ? { store: new SharedRateLimitStore({ name }), passOnStoreError: true } : {}
);

const createLimiter = (name, options) => {
  if (isTestMode) {
    return (req, res, next) => next();
  }
  return rateLimit({ ...options, ...limiterStore(name) });
};

// Global API limit — IP başına. 200/15dk (eski değer) modern bir SPA'nın
// normal kullanımını (anasayfa ilk yüklemede 10+ paralel istek, sağ raydaki
// çevrimiçi sayacı 10sn'de bir polling, birden fazla sekme/kullanıcı aynı
// IP'den) kolayca aşıp meşru trafiği 429'a düşürüyordu — artırıldı.
export const globalLimiter = createLimiter('global', {
  windowMs: 15 * 60 * 1000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla istek. Lütfen biraz bekleyin.' } },
  skip: (req) => req.path === '/api/health' || req.path === '/api/health/status',
});

// Auth — credential stuffing koruması
export const authLimiter = createLimiter('auth', {
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla deneme. 15 dakika sonra tekrar deneyin.' } },
});

// Kayıt / giriş / e-posta akışları ayrı sayaçlarda. Eskiden hepsi authLimiter'ı
// (IP başına 15dk'da 5, başarılı/başarısız hepsi sayılır) paylaşıyordu: formu bir
// iki kez hatalı gönderip (kullanıcı adı alınmış, zayıf şifre) sonra giriş yapan
// yeni oyuncu "Çok fazla deneme" alıyordu.

// Kayıt — yalnızca başarıyla açılan hesaplar sayılır (toplu hesap açmayı keser),
// hatalı form gönderimleri kullanıcıyı kilitlemez.
export const registerLimiter = createLimiter('register', {
  windowMs: 60 * 60 * 1000,
  max: 5,
  skipFailedRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Bu ağdan çok fazla hesap açıldı. Bir saat sonra tekrar deneyin.' } },
});

// Giriş — credential stuffing koruması: yalnızca başarısız denemeler sayılır.
export const loginLimiter = createLimiter('login', {
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla hatalı giriş denemesi. 15 dakika sonra tekrar deneyin.' } },
});

// Doğrulama e-postası / şifre sıfırlama — e-posta gönderen uçlar.
export const emailFlowLimiter = createLimiter('email-flow', {
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla istek. 15 dakika sonra tekrar deneyin.' } },
});

// Financial — deposit/withdraw
export const financialLimiter = createLimiter('financial', {
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla finansal işlem. 1 saat sonra tekrar deneyin.' } },
});

// Igames callback — provider-side ama savunma amaçlı
export const igamesCallbackLimiter = createLimiter('igames-callback', {
  windowMs: 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
});

// AI chat — cost kontrolü
export const chatLimiter = createLimiter('chat', {
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla mesaj gönderdiniz. 1 saat sonra tekrar deneyin.' } },
});

// Admin — abuse koruması
export const adminLimiter = createLimiter('admin', {
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
});

// Bonus claim
export const bonusLimiter = createLimiter('bonus', {
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
});

// Spin — brute-force / crash exploitation koruması
export const spinLimiter = createLimiter('spin', {
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla spin isteği. Lütfen yavaşlayın.' } },
});

// Admin test e-postası — gerçek SMTP'ye giden, kötüye kullanılabilecek uç.
export const emailTestLimiter = createLimiter('email-test', {
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMIT', message: 'Çok fazla test e-postası. 15 dakika sonra tekrar deneyin.' } },
});
