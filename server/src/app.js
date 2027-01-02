import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import mongoSanitize from 'express-mongo-sanitize';
import https from 'https';
import http from 'http';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync, readFileSync } from 'fs';
import { canonicalHostRedirect } from './utils/origins.js';
import { getDomainOrigins } from './tenancy/corsDomains.js';
import { getOnlineCount } from './services/onlineCount.js';
import { errorHandler, notFound } from './middleware/error.js';
import { globalLimiter } from './middleware/rateLimit.js';
import { createAdminIpAllowlist } from './middleware/adminIpAllowlist.js';
import authRoutes from './routes/auth.js';
import staffAuthRoutes from './routes/staffAuth.js';
import staff2faRoutes from './routes/staff2fa.js';
import web3AuthRoutes from './routes/web3Auth.js';
import socialAuthRoutes from './routes/socialAuth.js';
import eventsRoutes from './routes/events.js';
import betsRoutes from './routes/bets.js';
import transactionsRoutes from './routes/transactions.js';
import promotionsRoutes from './routes/promotions.js';
import tournamentsRoutes from './routes/tournaments.js';
import adminRoutes from './routes/admin.js';
import casinoRoutes from './routes/casino.js';
import User from './models/User.js';
import { enforceAgeGate } from './middleware/ageGate.js';
import { enforceInhouseSessionLimit } from './middleware/inhouseSessionLimit.js';
import { enforceInhouseRoundLimits } from './middleware/inhouseRoundLimits.js';
import { verifyInhouseCallback, createInhouseCallbackVerifier } from './middleware/inhouseCallbackSignature.js';
import { geoBlockRoutes, GAME_LAUNCH_ROUTES } from './middleware/geoBlock.js';
import { authenticateRoutes } from './middleware/routeAuth.js';
import { requireAuth } from './middleware/auth.js';
import { checkPlayerEligibility } from './services/responsibleGaming.js';
import helpRoutes from './routes/help.js';
import inhouseRoutes from './routes/inhouse.js';
import cryptoRoutes from './routes/crypto.js';
import kycRoutes from './routes/kyc.js';
import kycDocumentsRoutes from './routes/kycDocuments.js';
import sumsubWebhookRoute from './routes/sumsubWebhook.js';
import bankRoutes from './routes/bank.js';
import analyticsRoutes from './routes/analytics.js';
import admin2faRoutes from './routes/admin2fa.js';
import themeRoutes from './routes/theme.js';
import { createModulesRouter } from './routes/modules.js';
import { createModuleGate } from './middleware/moduleGate.js';
import { isModuleUsable } from './services/licensing/index.js';
import currencyRoutes from './routes/currency.js';
import vipRoutes from './routes/vip.js';
import localeConfigRoutes from './routes/localeConfig.js';
import demoRoutes from './demo/showcase.js';
import ticketRoutes from './routes/ticket.js';
import chatRoutes from './routes/chat.js';
import installRoutes from './routes/install.js';
import brandingRoutes from './routes/branding.js';
import pagesRoutes from './routes/pages.js';
import slikairRoutes from './routes/slikair.js';
import staticPagesRoutes from './routes/staticPages.js';
import gamesRoutes from './routes/games.js';
import adminModuleSettingsRoutes from './routes/adminModuleSettings.js';
import responsibleGamingRoutes, { adminRouter as responsibleGamingAdminRoutes } from './routes/responsibleGaming.js';
import riskRoutes from './routes/risk.js';
import healthRoutes from './routes/health.js';
import { createSeoPublicRouter, createSpaFallback, createSecurityHeaders, createModuleCsp } from './seo/http.js';
import { getSiteName } from './branding/index.js';
import { resolveTenantHost, isPlatformRequest } from './middleware/tenantHost.js';
import { resolveInternalTenant } from './middleware/internalTenant.js';
import manifestRoutes from './routes/manifest.js';
import { createHomologationLock } from './middleware/homologationLock.js';
import { createPlatformRouter } from './platform/routes/index.js';
import { createPartnerRouter } from './platform/routes/partner.js';
import { getTenancyMode } from './config/tenancy.js';
import { extensions, discoverExtensions } from './extensions/index.js';
import { createUsersRouter } from './routes/users.js';

await discoverExtensions();

const __dirname = dirname(fileURLToPath(import.meta.url));
const isProd = process.env.NODE_ENV === 'production';

// Igames Casino entegrasyonu ayrı (ücretli) bir pakettir, bu kurulumda hiç
// bulunmayabilir — bu yüzden statik değil, opsiyonel dinamik import ile
// yükleniyor. Paket yoksa /api/igames altında anlamlı bir 503 döner.
let igamesRoutes = null;
try {
  ({ default: igamesRoutes } = await import('./premium/igames/igames.js'));
} catch {
  // Igames entegrasyonu bu kurulumda mevcut değil.
}

// In-house oyun provider'ı (server/src/provider/) da ayrı (ücretli) bir
// pakettir — aynı opsiyonel yükleme deseni. providerRoutes: PROVIDER'ın
// (game-host) operatöre konuştuğu uç. inhouseProviderProxyRoutes: bu
// sitenin provider'a konuşan client'ı. getAllOperatorOrigins: provider'ın
// Operator modeline dayalı CORS origin listesi (paket yoksa boş Set'e düşer).
let providerRoutes = null;
let inhouseProviderProxyRoutes = null;
let getAllOperatorOrigins = async () => new Set();
// The wallet-callback signature check CORE runs before its debit layers: the in-house package's own
// HMAC verifier and Operator model, the same lookup the in-house router runs on its callback route.
let inhouseCallbackVerifier = null;
try {
  ({ default: providerRoutes } = await import('./premium/inhouse-provider/engine/routes/index.js'));
  ({ default: inhouseProviderProxyRoutes } = await import('./premium/inhouse-provider/inhouseProviderProxy.js'));
  ({ getAllOperatorOrigins } = await import('./premium/inhouse-provider/engine/services/operatorOriginCache.js'));
  const { verifySignature } = await import('./premium/inhouse-provider/engine/services/hmacSign.js');
  const { default: ProviderOperator } = await import('./premium/inhouse-provider/engine/models/Operator.js');
  inhouseCallbackVerifier = createInhouseCallbackVerifier({
    verifySignature,
    findOperator: (operatorKey) => ProviderOperator.findOne({ operatorKey }).select('+walletCallbackSecret').lean(),
    // The in-house router's operator for `/callback` without a key (inhouseProviderProxy.js).
    defaultOperatorKey: 'vip90',
  });

  // Modül yüklendi ama zorunlu env değişkenleri eksikse oyunlar sessizce
  // bozuk kalabilir (bkz. PROVIDER_SESSION_SECRET eksikliğinin 20 gün fark
  // edilmeden production'da oturum değişimini 500'letmesi) — süreci
  // durdurmadan yüksek sesle uyar.
  for (const name of ['GAME_HOST_URL', 'GAME_HOST_SECRET', 'PROVIDER_SESSION_SECRET']) {
    if (!process.env[name]) {
      console.error(`[config] Eksik ortam değişkeni: ${name} (in-house oyun provider'ı bozuk çalışabilir)`);
    }
  }
} catch {
  // In-house oyun provider'ı bu kurulumda mevcut değil.
}

// CORS allowlist: single mode keeps the historical CLIENT_URL / GAME_HOST_URL /
// Railway origins; multi mode derives it from the Domain collection (30s TTL,
// www/apex expanded). See tenancy/corsDomains.js.
function isDevTunnel(origin) {
  return !isProd && (origin.endsWith('.ngrok-free.dev') || origin === 'https://ngrok-free.dev');
}

// V15 — operator origins (Operator.allowedOrigins, DB-backed, 30s TTL cache)
// are honoured ONLY for the provider API (/api/provider/v1) and Socket.IO.
// The rest of the platform API accepts the static allowlist (CLIENT_URL,
// GAME_HOST_URL, Railway domain) and, outside production, ngrok tunnels.
// The source is injectable so tests can run without the premium package.
let operatorOriginsSource = () => getAllOperatorOrigins();
export function setOperatorOriginsSource(fn) {
  operatorOriginsSource = typeof fn === 'function' ? fn : () => getAllOperatorOrigins();
}

export const corsOptions = {
  origin: async (origin, cb) => {
    if (!origin) return cb(null, false);
    try {
      const allowedOrigins = await getDomainOrigins();
      if (allowedOrigins.has('*') || allowedOrigins.has(origin)) return cb(null, true);
      // Development only: ngrok tunnel desteği (Phase B10 — production'da kapalı)
      if (isDevTunnel(origin)) return cb(null, true);
      cb(new Error('CORS: ' + origin));
    } catch (err) {
      cb(err);
    }
  },
  credentials: true,
};

export const providerCorsOptions = {
  origin: async (origin, cb) => {
    if (!origin) return cb(null, false);
    if (isDevTunnel(origin)) return cb(null, true);
    try {
      const allowedOrigins = await getDomainOrigins();
      if (allowedOrigins.has('*') || allowedOrigins.has(origin)) return cb(null, true);
      const operatorOrigins = await operatorOriginsSource();
      if (operatorOrigins.has(origin)) return cb(null, true);
    } catch { /* DB erişilemezse reddedilir */ }
    cb(new Error('CORS: ' + origin));
  },
  credentials: true,
};

// Pre-built once; chosen per request by path.
const platformCors = cors(corsOptions);
const providerCors = cors(providerCorsOptions);

/**
 * Express `trust proxy` from TRUST_PROXY. Empty: 1 (one hop, the previous fixed value). A
 * whole number: that many hops. `false`: none. Anything else: a comma-separated list of the
 * proxy's addresses/CIDRs or Express names (`loopback`, `linklocal`, `uniquelocal`), passed
 * to Express as is (an invalid entry fails at startup). `true` (trust every hop) is refused:
 * any client could then choose its IP and, through X-Forwarded-Host, the host and tenant.
 * @param {string|undefined} raw
 * @returns {number|boolean|string[]}
 */
export function parseTrustProxy(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return 1;
  if (/^\d+$/.test(value)) return Number(value);
  if (value.toLowerCase() === 'false') return false;
  if (value.toLowerCase() === 'true') {
    throw new Error('TRUST_PROXY=true trusts every hop; set the proxy address (for example loopback or 10.0.0.2) or a hop count');
  }
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

/**
 * @param {object} [opts]
 * @param {object} [opts.gameRouters] tests: stand-ins for the optional game routers CORE mounts behind
 *   its player layers (`igames`: the casino aggregator router, `inhouseProvider`: the in-house provider
 *   proxy router). Defaults to the installed add-ons (null when not installed → 503).
 * @param {Function|null} [opts.inhouseCallbackVerifier] tests: stand-in for the in-house wallet-callback
 *   signature check (`(req, { operatorKey }) => boolean`). Defaults to the installed add-on's verifier;
 *   without one no callback counts as signed, so the CORE debit layers never act.
 */
export function createApp({
  extensionRegistry = extensions,
  gameRouters: { igames: igamesRouter = igamesRoutes, inhouseProvider: inhouseProviderRouter = inhouseProviderProxyRoutes } = {},
  inhouseCallbackVerifier: callbackVerifier = inhouseCallbackVerifier,
} = {}) {
  const app = express();
  // Reverse proxy arkasında req.protocol / req.ip / req.hostname doğru olsun. TRUST_PROXY boşsa
  // eskisi gibi 1 sekme; origin doğrudan erişilebiliyorsa gerçek proxy adresi verilmelidir (T9.1 F-7).
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  app.set('etag', 'strong'); // Phase E12

  // Kanonik host + HTTPS redirect (Phase B5)
  if (isProd) {
    app.use((req, res, next) => {
      const canonicalHost = canonicalHostRedirect(req.headers.host);
      if (canonicalHost) {
        return res.redirect(301, `https://${canonicalHost}${req.url}`);
      }
      if (req.headers['x-forwarded-proto'] && req.headers['x-forwarded-proto'] !== 'https') {
        return res.redirect(301, `https://${req.headers.host}${req.url}`);
      }
      next();
    });
  }

  // Helmet + base CSP (Phase B2); dev'de CSP kapalı (HMR için). Multi modda
  // kiracı henüz bilinmediği için SEO ek alan adları burada okunmaz — kiracı
  // çözümlemesinden sonra createModuleCsp katmanında kiracı bazında uygulanır.
  app.use(createSecurityHeaders({ isProd }));

  app.use((req, res, next) => (
    req.path.startsWith('/api/provider/v1') ? providerCors : platformCors
  )(req, res, next));
  app.use(compression({ level: 6, threshold: 1024 })); // Phase E2
  // Product callback routers need the tenant before any body parser consumes the stream.
  app.use(resolveInternalTenant());
  // A suspended or closed tenant keeps the modules' wind-down routes (exits owed to players).
  app.use(resolveTenantHost({ windDownRoute: (req, tenant) => extensionRegistry.windDownRoute(req.path, tenant) }));
  // Tenant-scoped SEO analytics CSP extras (multi mode) + product-module CSP sources (cspDirectives hook).
  app.use(createModuleCsp({ isProd, moduleDirectives: (req) => extensionRegistry.cspDirectives(req) }));
  app.use('/api', globalLimiter);
  // Preserve the admin IP boundary even for raw-body extension endpoints.
  app.use('/api/admin', createAdminIpAllowlist());
  app.use(extensionRegistry.custodialGate);
  extensionRegistry.mount(app, 'rawBodyRoutes');

  // A3 — logo/favicon/font dosyaları data: URL olarak JSON gövdede taşınır,
  // global 10kb sınırına sığmaz. Yalnızca bu yol için önce (daha büyük
  // limitli) bir parser çalıştırılır; body-parser zaten parse edilmiş
  // gövdeyi tekrar okumadığı için aşağıdaki global express.json bu istekler
  // için no-op olur — global limit diğer tüm uçlarda 10kb olarak kalır.
  app.use('/api/admin/branding', express.json({ limit: '1mb' }));
  // Slider Düzenleme Aracı: banner/hero slaytlarının görselleri (birden
  // fazla, her biri maks 500kb data: URL) branding'in tek dosyasından daha
  // büyük bir JSON gövdesi taşıyabilir — aynı öncelikli-parser deseni.
  app.use('/api/admin/pages', express.json({ limit: '6mb' }));
  // Wallet-callback alıcısı: HMAC doğrulaması imzalanan TAM ham gövdeyi
  // gerektiriyor (bkz. provider/services/hmacSign.js) — req.body'yi tekrar
  // JSON.stringify etmek anahtar sırası farkıyla imzayı sessizce bozabilir.
  app.use('/api/inhouse-provider/callback', express.json({
    verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); },
  }));
  // Sumsub webhook (V11): HMAC imzalanan TAM ham gövdeyi ister. Global parser
  // gövdeyi tüketirse rota kendi okuyucusuyla sonsuza dek bekler; bu yüzden
  // ham gövde burada yakalanır (global parser sonra no-op olur).
  // İP-6: kiracı segmentli URL de aynı ham gövdeyi yakalar; gizli anahtar
  // gövde ayrıştırılmadan önce kiracıya göre seçilir (spec §8.4).
  app.use(['/api/webhook/sumsub', '/api/webhook/sumsub/:tenantId'], express.json({
    limit: '100kb',
    verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); },
  }));
  // Module platform routes may declare a larger JSON limit (`platformRoutes[].bodyLimit`, max 1 MB).
  // Same priority-parser pattern, but only for that exact path and only on the platform host; any
  // other host or path falls through to the global 10 kB parser below.
  if (getTenancyMode() === 'multi') {
    for (const { path, limit } of extensionRegistry.platformBodyLimits?.() ?? []) {
      const parser = express.json({ limit });
      app.use(path, (req, res, next) => (
        isPlatformRequest(req.hostname, { path: req.originalUrl }) ? parser(req, res, next) : next()
      ));
    }
  }
  app.use(express.json({ limit: '10kb' })); // Phase B3
  app.use(express.urlencoded({ extended: false, limit: '10kb' }));
  app.use(mongoSanitize()); // Phase B12
  app.use(cookieParser());
  // İP-8 — tenant-aware PWA manifest. Must stay above express.static so the
  // build-time manifest from client/dist never shadows the per-tenant one.
  app.use(manifestRoutes);

  // HOMOLOGATION_MODE=true: payment and withdrawal routes answer 403 before any
  // handler runs (middleware/homologationLock.js). No-op when the flag is off.
  app.use(createHomologationLock());

  // KYC belgeleri statik sunulmaz: GET /api/kyc/documents/:id (kimlik doğrulamalı).

  // Production: static assets'i API routes'lardan ÖNCE serve et
  // Böylece /assets/*.js ve /assets/*.css istekleri doğru MIME type ile döner
  if (isProd) {
    const clientDist = join(__dirname, '../../client/dist');
    if (existsSync(clientDist)) {
      // Rota tablosu sunucunun KENDİ içindir (SPA 404 kararı); dışarı servis
      // edilmez — aksi hâlde 1 yıllık immutable cache'li statik dosya olarak
      // herkese açık hâle gelirdi.
      app.get('/routes.json', (req, res) => res.status(404).type('text/plain').send('Not found'));
      app.use(express.static(clientDist, {
        // Vite build çıktısı content-hash içerdiğinden uzun cache güvenlidir
        maxAge: '1y',
        immutable: true,
        // index.html'i static olarak servis etme; SPA fallback bunu halleder
        index: false,
        // sw.js/registerSW.js/workbox-*.js/manifest.webmanifest içerik-hash
        // TAŞIMAZ (her deploy'da aynı URL, farklı içerik) — üstteki 1 yıllık
        // immutable cache PWA'nın kendi güncelleme mekanizmasını (registerType:
        // 'autoUpdate') kırar: tarayıcı asla yeni sw.js'i görmediği için yeni
        // build'ler prod'a çıksa bile eski precache'ten servis etmeye devam
        // eder (2026-09-17'de gözlemlendi: sw.js Cloudflare'de "HIT", 10+ gün
        // önceki build'e ait, sert yenileme/sekme kapatma bile çözmedi).
        setHeaders: (res, filePath) => {
          if (/[/\\](sw\.js|sw-purge-api-cache\.js|registerSW\.js|workbox-[^/\\]+\.js|manifest\.webmanifest)$/.test(filePath)) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }));
    }
  }

  // The Platform Owner console is a separate SPA. It is never served by a
  // single-tenant install and, when configured, is available only on the
  // platform host (tenantHost applies the same host rule before this point).
  if (getTenancyMode() === 'multi') {
    const consoleDist = join(__dirname, '../../console/dist');
    const isPlatformHost = (req) => isPlatformRequest(req.hostname, { path: '/console' });
    if (isProd && existsSync(consoleDist)) {
      app.use('/console', (req, res, next) => {
        if (!isPlatformHost(req)) return res.status(404).json({ error: 'NOT_FOUND', message: 'Not found' });
        return next();
      }, express.static(consoleDist, { index: false }));
      app.get('/console/*', (req, res) => {
        if (!isPlatformHost(req)) return res.status(404).json({ error: 'NOT_FOUND', message: 'Not found' });
        return res.sendFile(join(consoleDist, 'index.html'));
      });
    } else {
      app.use('/console', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Console is not available' }));
    }
  } else {
    app.use('/console', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Console is only available in multi-tenant mode' }));
  }

  // Kurulum sihirbazı (K2) — ilk açılışta terminal gerektirmeden kurulabilsin
  app.use('/install', installRoutes);

  // Parsed module routers precede CORE route fallbacks.
  extensionRegistry.mount(app, 'routes');
  app.use('/api/auth', authRoutes);
  app.use('/api/staff/auth', staffAuthRoutes);
  app.use('/api/staff/auth/2fa', staff2faRoutes);
  if (getTenancyMode() === 'multi') {
    app.use('/api/platform', (req, res, next) => {
      if (!isPlatformRequest(req.hostname, { path: req.originalUrl })) return res.status(404).json({ error: 'NOT_FOUND', message: 'Not found' });
      return next();
    }, createPlatformRouter(extensionRegistry));
    app.use('/api/partner', (req, res, next) => {
      if (!isPlatformRequest(req.hostname, { path: req.originalUrl })) return res.status(404).json({ error: 'NOT_FOUND', message: 'Not found' });
      return next();
    }, createPartnerRouter());
  } else {
    app.use('/api/platform', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Platform API is only available in multi-tenant mode' }));
    app.use('/api/partner', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Partner API is only available in multi-tenant mode' }));
  }
  app.use('/api/auth/wallet', web3AuthRoutes);
  app.use('/api/auth', socialAuthRoutes);
  app.use('/api/users', createUsersRouter(extensionRegistry));
  app.use('/api/transactions', transactionsRoutes);
  app.use('/api/promotions', promotionsRoutes);
  app.use('/api/tournaments', tournamentsRoutes);
  app.use('/api/admin', adminRoutes);
  // Player layers in front of the game routers CORE mounts (the casino aggregator and the in-house
  // provider). Those routers authenticate inside, per route, so a CORE layer in front of them saw an
  // anonymous request and skipped: until this was fixed the 18+ gate never ran on a launch and the
  // in-house session ceiling never began a session there. `launchAuth` authenticates the launch routes
  // (GAME_LAUNCH_ROUTES) first, once per request (an anonymous launch still answers 401, never 403);
  // every other route under the mounts passes untouched to the router: the provider's HMAC-signed
  // callback (no session), closing a game (never blocked), catalogue and staff routes.
  // Geo-block (compliance policy `geoBlock`, action `play`) on the same launches; the in-house launch
  // is where the in-house provider session is created (its launch token is issued only here).
  const launchAuth = (mount) => authenticateRoutes({ paths: GAME_LAUNCH_ROUTES[mount], authenticate: requireAuth });
  const geoBlockLaunch = (mount) => geoBlockRoutes('play', { paths: GAME_LAUNCH_ROUTES[mount], authenticate: requireAuth });
  if (igamesRouter) {
    // 18+ gate on the Igames launch (2026-10-08; enforced since the launch is authenticated first).
    app.use('/api/igames', launchAuth('/api/igames'), enforceAgeGate(), geoBlockLaunch('/api/igames'), igamesRouter);
  } else {
    app.use('/api/igames', (req, res) => res.status(503).json({ error: 'MODULE_NOT_INSTALLED', message: 'Igames Casino entegrasyonu bu kurulumda mevcut değil.' }));
  }
  app.use('/api/inhouse', inhouseRoutes);
  // Çok-kiracılı in-house game provider (bkz. server/src/provider/) — merkezi
  // oyun sunucusunun operatör-tarafı API'si. /api/provider/v1: PROVIDER'ın
  // (game-host) bu operatöre konuştuğu uç, kendi launch/session JWT'siyle
  // korunuyor, module gate'ten BAĞIMSIZ (aksi halde oyun içi callback'ler
  // modül kapatılınca kırılırdı). /api/inhouse-provider: bu sitenin (Operatör
  // #1) provider'a konuşan client'ı — 'inhouse-games' modül gate'i altta
  // tanımlanıp aşağıda uygulanıyor (bkz. "M4" bloğu). Paket mevcut değilse
  // (opsiyonel dinamik import yukarıda) anlamlı bir 503 döner.
  if (providerRoutes) {
    app.use('/api/provider/v1', providerRoutes);
  } else {
    app.use('/api/provider/v1', (req, res) => res.status(503).json({ error: 'MODULE_NOT_INSTALLED', message: 'In-house oyun provider\'ı bu kurulumda mevcut değil.' }));
  }
  app.use('/api/help', helpRoutes);
  app.use('/api/bank', bankRoutes);
  app.use('/api/slikair', slikairRoutes);
  app.use('/api/admin/analytics', analyticsRoutes);
  app.use('/api/admin', adminModuleSettingsRoutes);
  app.use('/api/auth/2fa', admin2faRoutes);
  app.use('/api/theme', themeRoutes);
  app.use('/api/branding', brandingRoutes);
  // SEO: /robots.txt, /sitemap.xml (SPA fallback'ten ÖNCE) ve /api/seo (herkese açık)
  app.use(createSeoPublicRouter());
  app.use('/api/pages', pagesRoutes);
  app.use('/api/static-pages', staticPagesRoutes);
  app.use('/api/games', gamesRoutes);
  app.use('/api/currency', currencyRoutes);
  app.use('/api/vip', vipRoutes);

  // U5 — operatör saat dilimi (herkese açık; istemci render'da uygular)
  app.use('/api/locale-config', localeConfigRoutes);

  // V1 — demo vitrini: "modül gerektirir" rozetinin veri katmanı (herkese açık)
  app.use('/api/demo', demoRoutes);

  // M4 — modül kapalıyken zarif bozulma: ilgili bölümler 404 yerine anlamlı
  // 503 (MODULE_DISABLED) döner; site geri kalanında hatasız çalışır.
  const requireBetting = createModuleGate({ isUsable: isModuleUsable, moduleId: 'betting' });
  const requireCasinoContent = createModuleGate({ isUsable: isModuleUsable, moduleId: 'casino-content' });
  const requireInhouseGames = createModuleGate({ isUsable: isModuleUsable, moduleId: 'inhouse-games' });
  const requireCryptoPayment = createModuleGate({ isUsable: isModuleUsable, moduleId: 'crypto-payment' });
  const requireKycVerification = createModuleGate({ isUsable: isModuleUsable, moduleId: 'kyc-verification' });
  app.use('/api/modules', createModulesRouter(extensionRegistry)); // herkese açık — istemci menü/yönlendirme
  app.use('/api/events', requireBetting, eventsRoutes);
  app.use('/api/bets', requireBetting, betsRoutes);
  app.use('/api/casino', requireCasinoContent, casinoRoutes);
  if (inhouseProviderRouter) {
    // Layer order matters (refusals before side effects):
    //  0. launchAuth                 authenticates /launch once, so the layers below see the player
    //                                (anonymous /launch → 401; the HMAC /callback is not authenticated)
    //  1. enforceAgeGate             no 18+ consent record → the game does not open (403
    //                                AGE_CONFIRMATION_REQUIRED); requests without a player pass
    //  2. geoBlockLaunch             `play` geo-block on /launch (reuses the authentication above)
    //  3. verifyInhouseCallback      checks the wallet callback's HMAC signature (the add-on's own
    //                                verifier) and marks a signed callback; never answers itself
    //  4. enforceInhouseSessionLimit begins/continues the session when /launch succeeds; on every
    //                                SIGNED debit callback checks the ceiling and counts the round
    //  5. enforceInhouseRoundLimits  responsible-gaming limits on every SIGNED debit callback
    //                                (previously measured ONLY at launch)
    // The debit layers act only on a callback marked by 3: an unsigned request naming another
    // player must not touch that player's session. The session begin waits for the router's
    // success response, so a launch refused anywhere (here or in the router) begins no session.
    app.use(
      '/api/inhouse-provider',
      requireInhouseGames,
      launchAuth('/api/inhouse-provider'),
      enforceAgeGate(),
      geoBlockLaunch('/api/inhouse-provider'),
      verifyInhouseCallback({ verify: callbackVerifier }),
      enforceInhouseSessionLimit(),
      enforceInhouseRoundLimits({
        checkEligibility: checkPlayerEligibility,
        findUser: (externalPlayerId) => User.findOne({
          $or: [{ _id: externalPlayerId }, { username: externalPlayerId }],
        }).select('_id').lean(),
      }),
      inhouseProviderRouter,
    );
  } else {
    app.use('/api/inhouse-provider', (req, res) => res.status(503).json({ error: 'MODULE_NOT_INSTALLED', message: 'In-house oyun provider\'ı bu kurulumda mevcut değil.' }));
  }
  app.use('/api/crypto', requireCryptoPayment, cryptoRoutes);
  // KYC belge indirme: kimlik doğrulamalı, sahibi veya admin:kyc:read (modül kapısından önce).
  app.use('/api/kyc/documents', kycDocumentsRoutes);
  app.use('/api/kyc', requireKycVerification, kycRoutes);
  app.use('/api', sumsubWebhookRoute); // Sumsub webhook — module gate'den bağımsız
  app.use('/api/tickets', ticketRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/responsible-gaming', responsibleGamingRoutes);
  app.use('/api/admin/responsible-gaming', responsibleGamingAdminRoutes);
  app.use('/api/admin/risk', riskRoutes);
  // 2026-10-02: routes/health.js HİÇ MOUNT EDİLMEMİŞTİ — Health.jsx'in
  // çağırdığı /admin/health, /admin/health/system, /admin/health/services ve
  // /admin/health/metrics rotaları hiç var olmadığı için admin Health sayfası
  // tamamen 404 veriyordu. Mount yolu client'ın zaten beklediği yol.
  app.use('/api/admin/health', healthRoutes);

  // Health check — Render uptime monitoring için
  // version: çalışan sürüm (server/package.json; scripts/release.mjs üçünü
  // aynı numaraya çeker) — "canlıda hangi sürüm var" sorusunun cevabı.
  const APP_VERSION = (() => {
    try { return JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')).version || null; }
    catch { return null; }
  })();
  app.get('/api/health', (req, res) => res.json({ ok: true, env: process.env.NODE_ENV, version: APP_VERSION }));

  // Derin health/status — Status Page için (public, cache-friendly).
  // onlineCount: tek seferlik/guest kullanım için — bağlı client'lar artık
  // bunu polling ETMİYOR, canlı güncellemeler socket üzerinden 'online:count'
  // event'iyle geliyor (bkz. services/onlineCount.js, socket/handler.js).
  app.get('/api/health/status', async (req, res) => {
    // The online count is per tenant. A request without a tenant (the platform
    // host in multi mode) gets null instead of a rejected handler that never answers.
    let onlineCount = null;
    try { onlineCount = getOnlineCount(); } catch { onlineCount = null; }
    const result = { api: 'up', db: 'unknown', igames: 'unknown', oddsSource: 'unknown', payment: 'up', onlineCount };
    try {
      const mongoose = (await import('mongoose')).default;
      result.db = mongoose.connection.readyState === 1 ? 'up' : 'down';
    } catch { result.db = 'down'; }
    try {
      const { getActiveCasinoAggregator } = await import('./services/casinoAggregators/index.js');
      const start = Date.now();
      const agg = await getActiveCasinoAggregator();
      const ok = await Promise.race([
        agg.healthCheck(),
        new Promise(resolve => setTimeout(() => resolve(false), 3000)),
      ]);
      if (!ok) result.igames = 'down';
      else if (Date.now() - start > 2000) result.igames = 'degraded';
      else result.igames = 'up';
    } catch { result.igames = 'unavailable'; }
    // Kaynak sağlığı: eskiden sabit kodlanmış bir mirror'a HEAD atılıyordu. O
    // domain artık ölü ve zaten sync'in gerçek durumuyla hiçbir bağı yoktu —
    // endpoint "up" derken senkronizasyon 25 saattir kopuk olabiliyordu.
    // Artık gerçek sync sağlığı raporlanıyor.
    try {
      const { snapshot } = await import('./services/syncHealth.js');
      result.sync = snapshot();
      result.oddsSource = result.sync.live?.state === 'stale' ? 'down' : 'up';
    } catch {
      result.oddsSource = 'unknown';
    }
    // İP-10a: latest capacity window vs the İP-10 thresholds (no secrets).
    try {
      const { evaluateCapacity } = await import('./services/capacityMetrics.js');
      const capacity = await evaluateCapacity();
      result.capacity = {
        state: capacity.state,
        sockets: capacity.sockets,
        eventLoop: capacity.eventLoop,
        cpu: capacity.cpu,
      };
    } catch {
      result.capacity = { state: 'unknown', sockets: null, eventLoop: null, cpu: null };
    }
    res.set('Cache-Control', 'no-store');
    res.json(result);
  });

  // V9: risk stats moved to GET /api/admin/health/risk (staff auth + admin:risk:read).

  // Görsel proxy — hotlink korumalı CDN'lerden Origin header olmadan çeker
  // SECURITY FIX (H2): SSRF protection — block internal IPs and cloud metadata
  app.get('/api/img', (req, res) => {
    const raw = req.query.url;
    if (!raw) return res.status(400).end();
    let url;
    try { url = new URL(decodeURIComponent(raw)); } catch { return res.status(400).end(); }
    if (!['http:', 'https:'].includes(url.protocol)) return res.status(400).end();

    // Block internal/private IPs to prevent SSRF
    const hostname = url.hostname;
    const blockedPatterns = [
      /^127\./, /^10\./, /^172\.(1[6-9]|2[0-9]|3[01])\./, /^192\.168\./,
      /^0\./, /^localhost$/i, /^::1$/, /^\[::1\]$/,
      /^169\.254\./, // cloud metadata
      /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./, // carrier-grade NAT
    ];
    if (blockedPatterns.some(p => p.test(hostname))) {
      return res.status(403).json({ error: 'Internal URLs not allowed' });
    }

    const mod = url.protocol === 'https:' ? https : http;
    const proxyReq = mod.request(
      url,
      { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', 'Accept': 'image/*,*/*' } },
      (proxyRes) => {
        const ct = proxyRes.headers['content-type'] || 'image/jpeg';
        if (!ct.startsWith('image/')) return res.status(502).end();
        res.setHeader('Content-Type', ct);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        proxyRes.pipe(res);
      }
    );
    proxyReq.on('error', () => res.status(502).end());
    proxyReq.setTimeout(8000, () => { proxyReq.destroy(); res.status(504).end(); });
    proxyReq.end();
  });

  // API 404 — tanımsız /api/* route'ları için
  app.use('/api', notFound);

  // SPA fallback — non-API isteklerini index.html'e yönlendir. Rota tablosu
  // (client/dist/routes.json) varsa tabloda olmayan yol gerçek 404 + noindex
  // alır; tablo yoksa fail-open (tüm yollar 200, eski davranış).
  if (isProd) {
    const clientDist = join(__dirname, '../../client/dist');
    if (existsSync(clientDist)) {
      app.get('*', createSpaFallback({
        indexPath: join(clientDist, 'index.html'),
        routesPath: join(clientDist, 'routes.json'),
        getSiteName,
      }));
    }
  }

  app.use(errorHandler);
  return app;
}
