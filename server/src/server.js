import 'dotenv/config';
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
import { startMonitor } from './services/syncHealth.js';
import { startCleanupJob } from './jobs/cleanup.js';
import { startBonusExpiryJob } from './jobs/bonusExpiry.js';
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
import { initDefaultChatRoom } from './services/chat.js';
import { initDefaultRules, dedupeRuleNames } from './services/riskRule.js';
import { initDefaultSegments } from './services/playerSegment.js';
import { initDefaultSmsTemplates } from './services/smsTemplate.js';
import { initDefaultSmsSender } from './services/smsSender.js';
import { assertTenancyStartup, getTenancyMode, refreshTenantIdBackfillGate } from './config/tenancy.js';
import { assertTenancyModeMatchesDatabase } from './tenancy/modeGuard.js';
import { runTenancyBoot } from './tenancy/defaultTenant.js';
import { warnUnstampedUsers } from './tenancy/restamp.js';
import { startDemoJobs } from './jobs/demoJobs.js';
import { startCapacitySampler } from './services/capacityMetrics.js';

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
try {
  ({ startOddsSourceLiveSync } = await import('./premium/betting/jobs/oddsSourceLiveSync.js'));
  ({ startOddsSourceUpcomingSync } = await import('./premium/betting/jobs/oddsSourceUpcomingSync.js'));
  ({ startStatusTransition } = await import('./premium/betting/jobs/statusTransition.js'));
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

// Phase E13 — Graceful shutdown
async function shutdown(signal) {
  console.log(`\n${signal} received, starting graceful shutdown...`);
  try {
    // 1. Yeni istekleri kabul etme
    httpServer.close(() => console.log('✅ HTTP server closed'));
    io.close(() => console.log('✅ Socket.IO closed'));
    await extensions.stopJobs();
    // 2. Interval'ları temizle
    clearAllIntervals();
    console.log('✅ Job intervals cleared');
    // 3. DB bağlantısını kapat
    await mongoose.disconnect();
    console.log('✅ MongoDB connection closed');
    setTimeout(() => process.exit(0), 1000).unref();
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
    // Admin-adjusted crypto limits/rate/network survive a restart (V17); never throws.
    await hydrateCryptoSettings({ force: true });
    await runTenancyBoot();
    // G7 (spec §6.3): single mode only defaults to `log` once the G3 tenantId backfill
    // is recorded complete; until then unbacked documents would drop out of scoped reads.
    await refreshTenantIdBackfillGate();
    // Single mode: one warning when accounts the backfill left unstamped exist (repair: tenancy-restamp).
    void warnUnstampedUsers();
    await extensions.startJobs({ app, httpServer, io });
    httpServer.listen(PORT, () => console.log(`Server running on :${PORT}`));
    // O4 — kademeli yönetici yetkileri: varsayılan izin/rol setini oluşturur
    // (idempotent, koleksiyon boşsa doldurur). Daha önce hiçbir yerden
    // çağrılmadığı için Permission/Role koleksiyonları hep boştu.
    initDefaultPermissions()
      .then(() => initDefaultRoles()) // roller izinlere referans verir, sırayla çalışmalı
      // mevcut seed'de eksik kalan izinleri (ör. admin:activity:read) idempotent ekle
      .then(() => syncMissingPermissions())
      // roles boş olan role='admin' kullanıcılara super_admin ata — 2026-09-22'de
      // canlı olarak bulundu: bu adım hiç çalışmadığı için tek admin hesabı
      // panelin neredeyse tamamında "Yetki yok" hatası alıyordu.
      .then(() => migrateOrphanedAdminRoles())
      .catch(err => console.error('initDefaultPermissions/Roles error:', err.message));
    // O1 — VIP/seviye programı: varsayılan Bronze..Diamond seviyeleri
    initDefaultVipLevels()
      // Faz 9 (Material Symbols) öncesi kayıtların icon alanını glyph adına taşı
      .then(() => migrateLegacyVipIcons())
      .catch(err => console.error('initDefaultVipLevels/migrateLegacyVipIcons error:', err.message));
    // Yayın öncesi canlı olan modüller (slikair-payment) kayıt yoksa açık tohumlanır
    seedDefaultEnabledModules().catch(err => console.error('seedDefaultEnabledModules error:', err.message));
    // Footer/statik sayfalar: yasal metinler + kurumsal sayfa placeholder'ları
    seedDefaultPages().catch(err => console.error('seedDefaultPages error:', err.message));
    // P1 — sohbet: hiç oda yoksa "Genel Sohbet" odasını oluşturur
    initDefaultChatRoom().catch(err => console.error('initDefaultChatRoom error:', err.message));
    // Risk kuralları: Rules koleksiyonu boşsa varsayılan seti boot'ta bir kez doldurur
    // (initDefaultRules içinde countDocuments guard'ı var — idempotent)
    // dedupeRuleNames önce çalışır: name üzerindeki unique index, bu index
    // eklenmeden önceki eşzamanlı-çağrı bug'ından kalmış olabilecek çift
    // kayıtlar varsa kurulamaz — temizlik olmadan index sessizce kurulmaz.
    dedupeRuleNames()
      .then(() => initDefaultRules())
      .catch(err => console.error('initDefaultRules error:', err.message));
    // Segments sayfası: kriter motoru baştan beri çalışıyordu ama hiç
    // varsayılan segment yoktu, sayfa hep boş görünüyordu (denetim bulgusu)
    initDefaultSegments().catch(err => console.error('initDefaultSegments error:', err.message));
    // SMS Gateway demo şablonları — $setOnInsert ile yalnızca EKSİK anahtarları
    // ekler; operatörün düzenlediği/sildiği şablonlara dokunmaz.
    initDefaultSmsTemplates().catch(err => console.error('initDefaultSmsTemplates error:', err.message));
    initDefaultSmsSender().catch(err => console.error('initDefaultSmsSender error:', err.message));
    initSocket(io);
    // İP-10a: capacity measurement runs in both modes until the İP-10 thresholds.
    startCapacitySampler({ io });
    initCrashGameNamespace(io);
    initRouletteGameNamespace(io);
    startCleanupJob();
    startBonusExpiryJob();
    startCloseStaleGameSessionsJob();
    startKycExpiryJob();
    startCryptoWithdrawalReconcileJob();
    // T7.3: daily NGR/billing inputs (custodial + product module figures) at 00:30 UTC.
    startTenantDailyStatsJob();
    // Sistem e-postaları: eksik varsayılan (demo) şablonları ekle + zamanlanmış
    // gönderim işini başlat — panel "Sistem E-postaları" sayfası açılışta dolu gelsin.
    import('./services/mailTemplates.js')
      .then((m) => m.ensureDefaultMailTemplates())
      .then((r) => { if (r?.inserted) console.log(`[systemMail] ${r.inserted} varsayılan şablon eklendi`); })
      .catch((err) => console.error('ensureDefaultMailTemplates error:', err.message));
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
    // Casino statik cache'ini boot'ta ısıt (best-effort, non-blocking) — ilk
    // kullanıcı Igames API soğuk maliyetini beklemesin.
    import('./premium/igames/igamesCasinoService.js')
      .then(m => m.warmCache())
      .catch(() => {});
  })
  .catch(err => {
    console.error('DB connection error:', err.message);
    errorLogger.critical('db_connect', err.message);
    process.exit(1);
  });
