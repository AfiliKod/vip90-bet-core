import 'dotenv/config';
// Secrets policy first: multi-source conflicts, bad credential file permissions, malformed keyring,
// or plaintext wallet secrets in production stop the boot here (`config/secretBoot.js`).
import './bootSecrets.js';
import { extensions } from './extensions/index.js';

// Global console timing patch
['log', 'warn', 'error', 'info'].forEach(method => {
  const orig = console[method].bind(console);
  console[method] = (...args) => {
    const ts = new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
    orig(`[${ts}]`, ...args);
  };
});
import { createServer } from 'http';
import { Server } from 'socket.io';
import mongoose from 'mongoose';
import { createApp, providerCorsOptions } from './app.js';
import { connectDB } from './db.js';
import { initSocket } from './socket/handler.js';
import { startMonitor, markFeedStarted } from './services/syncHealth.js';
import { startCleanupJob } from './jobs/cleanup.js';
import { startBonusExpiryJob } from './jobs/bonusExpiry.js';
import { startTournamentsJob } from './jobs/tournaments.js';
import { startRewardPayoutsJob } from './jobs/rewardPayouts.js';
import { startCloseStaleGameSessionsJob } from './jobs/closeStaleGameSessions.js';
import { startKycExpiryJob } from './jobs/kycExpiry.js';
import { startCryptoWithdrawalReconcileJob } from './jobs/cryptoWithdrawalReconcile.js';
import { startTenantDailyStatsJob } from './jobs/tenantDailyStats.js';
import { hydrateCryptoSettings } from './services/cryptoSettings.js';
import { initSentry } from './services/sentry.js';
import { errorLogger } from './services/errorLogger.js';
import { initDefaultPermissions, initDefaultRoles, migrateOrphanedAdminRoles, syncMissingPermissions } from './services/permissions.js';
import { seedDefaultEnabledModules } from './modules/index.js';
import { initDefaultVipLevels, migrateLegacyVipIcons } from './services/vip.js';
import { seedDefaultPages } from './services/staticPages.js';
import { runBootSeed } from './services/bootSeed.js';
import { initDefaultChatRoom } from './services/chat.js';
import { initDefaultRules, dedupeRuleNames } from './services/riskRule.js';
import { initDefaultSegments } from './services/playerSegment.js';
import { initDefaultSmsTemplates } from './services/smsTemplate.js';
import { initDefaultSmsSender } from './services/smsSender.js';
import { assertTenancyStartup, getTenancyMode, refreshTenantIdBackfillGate } from './config/tenancy.js';
import { alignAuditTtlIndexes } from './config/auditRetention.js';
import { assertTenancyModeMatchesDatabase } from './tenancy/modeGuard.js';
import { runTenancyBoot } from './tenancy/defaultTenant.js';
import { warnUnstampedUsers } from './tenancy/restamp.js';
import { startDemoJobs } from './jobs/demoJobs.js';
import { startCapacitySampler } from './services/capacityMetrics.js';
import { processRole, servesHttp, runsJobs, platformJobsEnabled } from './config/role.js';
import { connectSharedStore, closeSharedStore, sharedStoreKind } from './scale/sharedStore.js';
import { attachSocketAdapter } from './scale/socketAdapter.js';
import {
  createDbLease, createLeasedRunner, createLeaseOrphanCheck, leaseNamespaces, leaseSettings, PROCESS_HOLDER_ID,
} from './scale/jobLease.js';
import { runShutdownHooks } from './scale/shutdownHooks.js';
import { createServer as createPlainHttpServer } from 'http';

// What this process runs: all (default, one server), web (HTTP + Socket.IO) or worker (background jobs).
// An unknown ROLE stops the boot here. See config/role.js and docs/product/02-yapilandirma.md "Several app servers".
let ROLE;
try {
  ROLE = processRole();
} catch (e) {
  console.error('[scale] ' + e.message);
  process.exit(1);
}

try {
  assertTenancyStartup();
} catch (e) {
  for (const p of e.problems ?? [e.message]) console.error('[tenancy] ' + p);
  process.exit(1);
}

if (getTenancyMode() === 'multi') {
  // N6 gates: persist every scope violation per day for SCOPE_GATE_ENV
  // (staging/production); nothing is recorded when it is unset.
  const { installScopeTelemetry } = await import('./platform/services/scopeTelemetry.js');
  installScopeTelemetry();
}

// Igames reconciliation script ayrı (ücretli) bir pakettir — bu kurulumda
// hiç bulunmayabilir (bkz. app.js'deki aynı opsiyonel yükleme deseni).
let startReconciliation = () => {};
try {
  ({ startReconciliation } = await import('./premium/igames/reconcileIgames.js'));
} catch {
  // Igames entegrasyonu bu kurulumda mevcut değil.
}

// In-house oyun provider'ı (server/src/provider/) da ayrı (ücretli) bir
// pakettir — aynı opsiyonel yükleme deseni.
let initCrashGameNamespace = () => {};
let initRouletteGameNamespace = () => {};
let startWalletCallbackRetryWorker = () => {};
try {
  ({ initCrashGameNamespace } = await import('./premium/inhouse-provider/engine/games/crashGame.js'));
  ({ initRouletteGameNamespace } = await import('./premium/inhouse-provider/engine/games/rouletteGame.js'));
  ({ startWalletCallbackRetryWorker } = await import('./premium/inhouse-provider/engine/services/retryOutbox.js'));
} catch {
  // In-house oyun provider'ı bu kurulumda mevcut değil.
}

// Bahis sonuçlandırma motoru (oran çekme + sync job'ları) da ayrı (ücretli)
// bir pakettir — aynı opsiyonel yükleme deseni. Event/Bet modelleri ve
// routes/events.js|bets.js çekirdekte kalıyor, yalnızca bu job'lar taşınıyor.
let startOddsSourceLiveSync = () => {};
let startOddsSourceUpcomingSync = () => {};
let startStatusTransition = () => {};
// Whether the odds sync jobs exist here: without them syncHealth never watches the odds feeds (D-10).
let oddsSyncJobsLoaded = false;
try {
  ({ startOddsSourceLiveSync } = await import('./premium/betting/jobs/oddsSourceLiveSync.js'));
  ({ startOddsSourceUpcomingSync } = await import('./premium/betting/jobs/oddsSourceUpcomingSync.js'));
  ({ startStatusTransition } = await import('./premium/betting/jobs/statusTransition.js'));
  oddsSyncJobsLoaded = true;
} catch {
  // Bahis sonuçlandırma motoru bu kurulumda mevcut değil.
}

const app = createApp();

// Phase C2 — Sentry init
await initSentry(app);

const httpServer = createServer(app);
export const io = new Server(httpServer, { cors: providerCorsOptions });
import { setIO } from './services/socketEmitter.js';
setIO(io);

// Several app servers (REDIS_URL): the shared store (OAuth state, 2FA challenges, rate-limit counters,
// token-version invalidations, product modules' locks) and the Socket.IO Redis adapter must be up before
// anything uses them. With REDIS_URL set and Redis unreachable the process refuses to start: running on
// private copies of state that must be shared would break logins and broadcasts silently. Without REDIS_URL:
// in-process, as before.
let socketAdapter = { kind: 'memory', close: async () => {} };
try {
  await connectSharedStore();
  socketAdapter = await attachSocketAdapter(io);
} catch (e) {
  console.error(`[scale] REDIS_URL is set but Redis is not usable (${e?.message || e}); refusing to start`);
  process.exit(1);
}
if (sharedStoreKind() === 'memory' && ROLE !== 'all') {
  console.warn(`[scale] ROLE=${ROLE} without REDIS_URL: sockets, OAuth state and rate limits are per process — run exactly one web process or set REDIS_URL`);
}
// One process (ROLE=all, no REDIS_URL) starts the platform schedulers directly, as before; as soon as the
// deployment can have several processes they run under one lease (`platform:schedulers`).
const PLATFORM_LEASED = ROLE !== 'all' || sharedStoreKind() === 'redis';
console.log(`[scale] role ${ROLE}, shared state ${sharedStoreKind()}, platform schedulers ${PLATFORM_LEASED ? 'leased' : 'direct'}, process ${PROCESS_HOLDER_ID}`);

const PORT = process.env.PORT || 3001;

// Track all intervals for graceful shutdown (Phase E13)
const intervals = [];
const wrapInterval = (fn, ms) => {
  const id = setInterval(fn, ms);
  intervals.push(id);
  return id;
};

// Patch startXxx fonksiyonlarını wrapInterval kullanacak şekilde override et
import { setInterval as _setInterval } from 'timers';
// (Daha temiz: interval'ları jobs içinde track etmek için jobManager pattern)
// Şimdilik: startXxx çağrılarından dönen interval'ları manuel track edeceğiz.

const _intervals = new Set();
const _origSetInterval = global.setInterval;
global.setInterval = (fn, ms, ...args) => {
  const id = _origSetInterval(fn, ms, ...args);
  _intervals.add(id);
  return id;
};
const clearAllIntervals = () => {
  for (const id of _intervals) clearInterval(id);
  _intervals.clear();
};

// Leased background work of this process: stopped and released on shutdown so a standby process takes over
// at once instead of after the lease TTL.
let platformRunner = null;
let workerHealthServer = null;
let shuttingDown = false;

// Phase E13 — Graceful shutdown
async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, starting graceful shutdown...`);
  try {
    // 1. Yeni istekleri kabul etme
    httpServer.close(() => console.log('✅ HTTP server closed'));
    io.close(() => console.log('✅ Socket.IO closed'));
    workerHealthServer?.close();
    // Product modules' shutdown hooks (their own leases, e.g. the in-house round loops): all at once, bounded by
    // SHUTDOWN_HOOK_TIMEOUT_MS, never throwing, so a hanging hook cannot hold the process or skip the steps below.
    const hooks = await runShutdownHooks();
    if (hooks.done.length) console.log(`✅ Shutdown hooks done: ${hooks.done.join(', ')}`);
    await extensions.stopJobs();
    // 2. Interval'ları temizle
    clearAllIntervals();
    console.log('✅ Job intervals cleared');
    // The platform schedulers' lease: released so another process takes over at once.
    await platformRunner?.stop().catch(() => {});
    await socketAdapter.close().catch(() => {});
    await closeSharedStore();
    // 3. DB bağlantısını kapat
    await mongoose.disconnect();
    console.log('✅ MongoDB connection closed');
    setTimeout(() => process.exit(exitCode), 1000).unref();
  } catch (e) {
    console.error('Shutdown error:', e);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Periyodik arka plan job'larının (LiveSync/UpcomingSync/wallet retry/
// reconciliation/monitor) hiçbiri kendi async hatasını yakalamıyor — daha
// önce hiçbir global unhandledRejection/uncaughtException handler'ı yoktu,
// bu yüzden geçici bir ağ/DB zaman aşımı (ör. yoğun sistem yükü altında
// MongoNetworkTimeoutError) TÜM süreci çökertip systemd'yi restart-loop'a
// sokuyordu (2026-09-17'de production'da gözlemlendi — restart counter
// dakikalar içinde 60'ı geçti). unhandledRejection artık süreci
// ÇÖKERTMİYOR, sadece loglanıyor — bu sınıftaki geçici hatalar zaten
// interval'ın bir sonraki turunda kendiliğinden düzelir. uncaughtException
// (senkron hata, süreç durumu güvenilmez olabilir) hâlâ kontrollü çıkış
// yapıyor ama artık en azından errorLogger'a düşüyor.
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error('Unhandled Rejection:', message);
  errorLogger.critical('unhandled_rejection', message, {
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err.message);
  errorLogger.critical('uncaught_exception', err.message, { stack: err.stack });
  process.exit(1);
});

// Mixed-mode startup guard: no model may auto-build indexes until the tenancy mode
// has been checked against the database below. A single-mode process on a
// multi-tenant database would recreate User's global unique indexes through
// autoIndex and silently break per-tenant uniqueness (migration 0010).
mongoose.set('autoIndex', false);

/**
 * The platform's periodic jobs (one set per deployment). One process: started directly. Several: started by
 * the holder of the `platform:schedulers` lease. None of them has a stop of its own, which is why losing that
 * lease restarts the process (systemd) rather than run them twice.
 */
function startPlatformSchedulers() {
  startCleanupJob();
  startBonusExpiryJob();
  startTournamentsJob();
  // Reward payouts a product module has not taken yet (noncustodial tenants), retried with back-off.
  startRewardPayoutsJob();
  startCloseStaleGameSessionsJob();
  startKycExpiryJob();
  startCryptoWithdrawalReconcileJob();
  // T7.3: daily NGR/billing inputs (custodial + product module figures) at 00:30 UTC.
  startTenantDailyStatsJob();
  // Sistem e-postaları: zamanlanmış gönderim işi (varsayılan şablonlar runBootSeed'de).
  import('./services/systemMail.js')
    .then((m) => m.startScheduledMailJob())
    .catch((err) => console.error('startScheduledMailJob error:', err.message));
  // SMS zamanlanmış gönderim işi — e-posta işiyle aynı model: 15 dk'da bir
  // `schedule.enabled` olan şablonların vadesini kontrol eder (ilk run
  // 30 sn sonra; DB bağlanmadan sorgu atmaz).
  import('./services/smsTemplate.js')
    .then((m) => m.startScheduledSmsJob())
    .catch((err) => console.error('startScheduledSmsJob error:', err.message));
  startWalletCallbackRetryWorker();
  startStatusTransition(io);
  if (oddsSyncJobsLoaded) {
    // The feeds are watched from their jobs' start (and only while sports betting is offered somewhere).
    markFeedStarted('live');
    markFeedStarted('upcomingOdds');
  }
  startOddsSourceLiveSync(io);
  startOddsSourceUpcomingSync(io);
  startDemoJobs()
    .then((started) => {
      if (started.length) console.log('[demo] started: ' + started.join(', '));
    })
    .catch((err) => console.error('startDemoJobs error:', err.message));
  // Job'lar tamamen asılıp hiç rapor vermediğinde de bayatlığı yakala
  startMonitor();
  startReconciliation();
}

const platformAlert = (level, category, message, meta) => import('./services/alert.js')
  .then((m) => m.sendAlert(level, category, message, meta))
  .catch((err) => console.error('[scale] alert not sent:', err?.message || err));

/** Several processes: the platform schedulers run under one lease; the holder that loses it restarts. */
async function startLeasedPlatformSchedulers() {
  const { JobLease } = await import('./models/JobLease.js');
  const timing = leaseSettings(process.env);
  if (timing.error) console.warn(`[scale] ${timing.error}`);
  platformRunner = createLeasedRunner({
    lease: createDbLease({ key: 'platform:schedulers', collection: JobLease.collection, ttlMs: timing.ttlMs, marginMs: timing.marginMs }),
    renewMs: timing.renewMs,
    onAcquire: () => {
      startPlatformSchedulers();
      console.log(`[scale] platform schedulers started on ${PROCESS_HOLDER_ID}`);
    },
    onLose: (why) => {
      if (why === 'stopping') return;
      void platformAlert('CRITICAL', 'job_lease_lost', `Platform schedulers stopped on ${PROCESS_HOLDER_ID}: lease lost (${why}); the process restarts`, { holder: PROCESS_HOLDER_ID, why });
      void shutdown('PLATFORM_LEASE_LOST', 1);
    },
  });
  await platformRunner.start();
  if (!platformRunner.isHolder()) console.log(`[scale] platform schedulers: standby (held by ${platformRunner.status().leaseHolder})`);
}

/**
 * Every process of a leased deployment: alerts when a lease of the platform collection has had no holder for 2
 * minutes: the platform schedulers' (`platform:`) and those of every namespace a product module registered
 * (`registerLeaseNamespace`, e.g. the in-house round loops' `inhouse:rounds:`), read on every check.
 */
function startPlatformLeaseOrphanMonitor() {
  import('./models/JobLease.js').then(({ JobLease }) => {
    const check = createLeaseOrphanCheck({ collection: JobLease.collection, prefixes: leaseNamespaces, orphanMs: 120_000, alert: platformAlert });
    const t = setInterval(() => { void check(); }, 30_000);
    t.unref?.();
  }).catch((err) => console.error('[scale] platform lease monitor not started:', err?.message || err));
}

/**
 * ROLE=worker: no public port. With WORKER_HEALTH_PORT set, `GET /healthz` on WORKER_HEALTH_HOST (default
 * 127.0.0.1) answers the role, the Mongo state and whether this process holds the platform schedulers' lease
 * (200 while Mongo is connected, 503 otherwise): for the process supervisor or an internal probe.
 */
function startWorkerHealth() {
  // A worker has no listening socket of its own; keep the event loop alive explicitly.
  setInterval(() => {}, 60 * 60 * 1000);
  const port = Number(process.env.WORKER_HEALTH_PORT);
  if (!port) {
    console.log(`[scale] role ${ROLE}: no HTTP port (set WORKER_HEALTH_PORT for GET /healthz)`);
    return;
  }
  const host = process.env.WORKER_HEALTH_HOST || '127.0.0.1';
  workerHealthServer = createPlainHttpServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') { res.writeHead(404).end(); return; }
    const mongoUp = mongoose.connection.readyState === 1;
    const body = {
      role: ROLE, process: PROCESS_HOLDER_ID, mongo: mongoUp ? 'up' : 'down', sharedState: sharedStoreKind(),
      platformSchedulers: platformRunner ? (platformRunner.isHolder() ? 'held' : 'standby') : 'off',
    };
    res.writeHead(mongoUp ? 200 : 503, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  workerHealthServer.listen(port, host, () => console.log(`[scale] worker health on http://${host}:${port}/healthz`));
}

connectDB()
  .then(async () => {
    try {
      await assertTenancyModeMatchesDatabase();
    } catch (err) {
      console.error('Tenancy mode guard error:', err.message);
      errorLogger.critical('tenancy_mode_guard', err.message);
      process.exit(1);
      return;
    }
    // Mode matches the database: build exactly what autoIndex would have built for
    // the models compiled so far; models compiled later index normally again.
    mongoose.set('autoIndex', true);
    // Like autoIndex, a failed build is logged, not fatal.
    const modelNames = mongoose.modelNames();
    const indexBuilds = await Promise.allSettled(modelNames.map((name) => mongoose.model(name).createIndexes()));
    indexBuilds.forEach((result, i) => {
      if (result.status === 'rejected') console.error(`Index build failed for ${modelNames[i]}:`, result.reason?.message);
    });
    // A TTL index keeps the expiry it was built with: bring the audit TTLs to AUDIT_RETENTION_DAYS (lengthen
    // always, shorten only when set explicitly). Never fatal (config/auditRetention.js).
    await alignAuditTtlIndexes(mongoose.connection.db).catch((err) => console.error('Audit TTL alignment failed:', err?.message));
    // Admin-adjusted crypto limits/rate/network survive a restart (V17); never throws.
    await hydrateCryptoSettings({ force: true });
    await runTenancyBoot();
    // G7 (spec §6.3): single mode only defaults to `log` once the G3 tenantId backfill
    // is recorded complete; until then unbacked documents would drop out of scoped reads.
    await refreshTenantIdBackfillGate();
    // Single mode: one warning when accounts the backfill left unstamped exist (repair: tenancy-restamp).
    void warnUnstampedUsers();
    // Product modules' jobs only where jobs run (ROLE=all|worker): a web process starts none. Each module leases
    // its own work, so several job processes are safe (docs/product/13-product-module-api.md, `jobs`).
    if (runsJobs(ROLE)) await extensions.startJobs({ app, httpServer, io, role: ROLE });
    if (servesHttp(ROLE)) {
      httpServer.listen(PORT, () => console.log(`Server running on :${PORT}${ROLE === 'all' ? '' : ` (role ${ROLE})`}`));
    } else {
      startWorkerHealth();
    }
    if (PLATFORM_LEASED) startPlatformLeaseOrphanMonitor();
    if (!runsJobs(ROLE)) {
      // Socket namespaces and the capacity sampler only; seeds and every job run on the worker process(es).
      initSocket(io);
      startCapacitySampler({ io });
      initCrashGameNamespace(io);
      initRouletteGameNamespace(io);
      import('./premium/igames/igamesCasinoService.js').then(m => m.warmCache()).catch(() => {});
      console.log('[scale] role web: background jobs run on the worker process(es)');
      return;
    }
    // O4 — kademeli yönetici yetkileri: varsayılan izin/rol setini oluşturur
    // (idempotent, koleksiyon boşsa doldurur). Daha önce hiçbir yerden
    // çağrılmadığı için Permission/Role koleksiyonları hep boştu.
    // Single-operator default data; skipped in multi mode, where each tenant is seeded at provisioning (bootSeed.js).
    // Not awaited: a slow seeder never delays the boot (as before).
    void runBootSeed({
      mode: getTenancyMode(),
      seeders: [
        // O4 — kademeli yönetici yetkileri: varsayılan izin/rol seti (idempotent); roller izinlere referans verir,
        // eksik izinler eklenir, rolü olmayan role='admin' kullanıcılar super_admin olur (2026-09-22 bulgusu).
        { name: 'initDefaultPermissions/Roles', run: () => initDefaultPermissions().then(() => initDefaultRoles()).then(() => syncMissingPermissions()).then(() => migrateOrphanedAdminRoles()) },
        // O1 — VIP/seviye programı; Faz 9 öncesi kayıtların icon alanı glyph adına taşınır
        { name: 'initDefaultVipLevels/migrateLegacyVipIcons', run: () => initDefaultVipLevels().then(() => migrateLegacyVipIcons()) },
        // Footer/statik sayfalar: yasal metinler + kurumsal sayfa placeholder'ları
        { name: 'seedDefaultPages', run: () => seedDefaultPages() },
        // P1 — sohbet: hiç oda yoksa "Genel Sohbet"
        { name: 'initDefaultChatRoom', run: () => initDefaultChatRoom() },
        // Risk kuralları: önce eşzamanlı-çağrı bug'ından kalmış çift isimler temizlenir (unique index), sonra varsayılan set
        { name: 'initDefaultRules', run: () => dedupeRuleNames().then(() => initDefaultRules()) },
        // Segments sayfası boş görünmesin (denetim bulgusu)
        { name: 'initDefaultSegments', run: () => initDefaultSegments() },
        // SMS Gateway demo şablonları ($setOnInsert, yalnız eksik anahtarlar) ve varsayılan gönderici
        { name: 'initDefaultSmsTemplates', run: () => initDefaultSmsTemplates() },
        { name: 'initDefaultSmsSender', run: () => initDefaultSmsSender() },
        // Sistem e-postaları: eksik varsayılan (demo) şablonlar — panel "Sistem E-postaları" açılışta dolu gelsin
        { name: 'ensureDefaultMailTemplates', run: () => import('./services/mailTemplates.js').then((m) => m.ensureDefaultMailTemplates()).then((r) => { if (r?.inserted) console.log(`[systemMail] ${r.inserted} varsayılan şablon eklendi`); }) },
      ],
    });
    // Yayın öncesi canlı olan modüller (slikair-payment) kayıt yoksa açık tohumlanır (her iki modda)
    seedDefaultEnabledModules().catch(err => console.error('seedDefaultEnabledModules error:', err.message));
    // Socket namespaces only where clients connect. A worker still emits (schedulers, module jobs): through the
    // Redis adapter those emits reach the web instances' clients.
    if (servesHttp(ROLE)) {
      initSocket(io);
      // İP-10a: capacity measurement runs in both modes until the İP-10 thresholds.
      startCapacitySampler({ io });
      initCrashGameNamespace(io);
      initRouletteGameNamespace(io);
    }
    // Platform schedulers: directly on one process; under the `platform:schedulers` lease when there can be
    // several. PLATFORM_JOBS=off keeps a worker to the product modules' jobs.
    if (!PLATFORM_LEASED) {
      startPlatformSchedulers();
    } else if (platformJobsEnabled()) {
      await startLeasedPlatformSchedulers();
    } else {
      console.log('[scale] PLATFORM_JOBS=off: this process runs no platform scheduler');
    }
    // Casino statik cache'ini boot'ta ısıt (best-effort, non-blocking) — ilk
    // kullanıcı Igames API soğuk maliyetini beklemesin. (Per process: it is a cache.)
    if (servesHttp(ROLE)) {
      import('./premium/igames/igamesCasinoService.js')
        .then(m => m.warmCache())
        .catch(() => {});
    }
  })
  .catch(err => {
    console.error('DB connection error:', err.message);
    errorLogger.critical('db_connect', err.message);
    process.exit(1);
  });
