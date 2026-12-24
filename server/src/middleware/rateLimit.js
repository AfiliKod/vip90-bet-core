import rateLimit from 'express-rate-limit';
import { SharedRateLimitStore } from '../scale/rateLimitStore.js';
import { sharedStoreKind } from '../scale/sharedStore.js';
import { getTenancyMode } from '../config/tenancy.js';

// Test mode check
const isTestMode = process.env.NODE_ENV === 'test' || process.env.E2E_TEST === 'true';

// Several app servers (REDIS_URL): the counters live in Redis, so a limit holds across instances. A Redis
// outage lets requests through (logged by the Redis client) rather than failing every request. Without
// REDIS_URL: express-rate-limit's in-process MemoryStore.
export const limiterStore = (name, env = process.env) => (
  sharedStoreKind(env) === 'redis' ? { store: new SharedRateLimitStore({ name }), passOnStoreError: true } : {}
);

/**
 * Multi mode: the platform-wide per-IP ceiling of a tenant-scoped limiter is this many times its per-tenant
 * limit. One IP (a carrier NAT, an office) may use the full budget of up to this many operators at once;
 * beyond that it is treated as abuse whichever operators it spreads over. Platform-configured (a constant,
 * like every limit here).
 */
export const IP_CEILING_MULTIPLIER = 4;

/** The tenant part of a tenant-scoped key: the request's resolved tenant, or `platform` on the platform host. */
export const tenantKeyPart = (req) => (req.tenant?.id ? `t:${String(req.tenant.id)}` : 'platform');

/**
 * One limiter.
 *
 * scope `tenant` (every player-facing and operator-staff limiter): in multi mode the budget is per
 * tenant + IP (`t:<tenantId>|<ip>`, the tenant resolved from the verified host before any limiter runs), so
 * one operator's traffic never uses up another operator's budget; in front of it a platform-wide per-IP
 * ceiling (`<name>-ip-ceiling`, IP_CEILING_MULTIPLIER × the limit, same window and counting rules) still
 * stops one IP spread over many operators. In single mode the key is the IP and there is no ceiling: exactly
 * the limiter as it was.
 *
 * scope `ip`: per IP across the platform (callers that are not an operator's players or staff).
 *
 * @param {string} name — the store key prefix (`rl:<name>:`)
 * @param {object} options — express-rate-limit options (`max`/`limit`, `windowMs`, `skip`, …)
 * @param {{ scope?: 'tenant'|'ip', env?: object, tenancyMode?: () => string,
 *   store?: (name: string) => object, ceilingMultiplier?: number }} [opts] — `store`: tests
 */
export function buildLimiter(name, options, {
  scope = 'tenant', env = process.env, tenancyMode = () => getTenancyMode(env),
  store = (storeName) => limiterStore(storeName, env), ceilingMultiplier = IP_CEILING_MULTIPLIER,
} = {}) {
  if (scope === 'ip') return rateLimit({ ...options, ...store(name) });
  if (scope !== 'tenant') throw new Error(`unknown rate limit scope ${scope}`);
  const multi = () => tenancyMode() === 'multi';
  const perTenant = rateLimit({
    ...options,
    ...store(name),
    keyGenerator: (req) => (multi() ? `${tenantKeyPart(req)}|${req.ip}` : req.ip),
  });
  const { max, limit, ...rest } = options;
  const ceiling = rateLimit({
    ...rest,
    limit: (limit ?? max) * ceilingMultiplier,
    ...store(`${name}-ip-ceiling`),
    keyGenerator: (req) => req.ip,
    skip: (req, res) => !multi() || Boolean(options.skip?.(req, res)),
  });
  return function tenantScopedLimiter(req, res, next) {
    ceiling(req, res, (err) => (err ? next(err) : perTenant(req, res, next)));
  };
}

const createLimiter = (name, options, opts) => {
  if (isTestMode) {
    return (req, res, next) => next();
  }
  return buildLimiter(name, options, opts);
};

// Scopes (docs/product/05-api-referansi.md § Rate limiting): every limiter below is `tenant` scoped
// (players and operator staff) except igamesCallbackLimiter (`ip`: provider servers, not an operator's
// users). Requests on the platform host have no tenant and count in the `platform` bucket.

// Global API limit — kiracı + IP başına (multi), IP başına (single). 200/15dk (eski değer) modern bir SPA'nın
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

// Personel girişi (/api/staff/auth/login) — oyuncu girişinden ayrı sayaç (oyuncuların hatalı denemeleri
// personeli kilitlemez); yalnızca başarısız denemeler sayılır. Kiracı + IP (platform alanında `platform`).
export const staffLoginLimiter = createLimiter('staff-login', {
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
}, { scope: 'ip' });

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
