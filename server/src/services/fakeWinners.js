import Setting from '../models/Setting.js';
import Event from '../models/Event.js';
import { addRecentWinner } from './liveGameStream.js';
import { getActiveCasinoAggregator } from './casinoAggregators/index.js';
import { isModuleUsable } from './licensing/index.js';
import { getIO } from './socketEmitter.js';
import { getTenancyMode } from '../config/tenancy.js';
import { getDefaultTenantId } from '../tenancy/defaultTenantId.js';
import { clientsRoom } from '../tenancy/tenantKeys.js';
import { publishToTenant } from '../socket/publish.js';
import { DEFAULT_CURRENCY_CODE } from '../currency/registry.js';

/**
 * "Son Kazananlar" simülasyonu — kullanıcı isteği üzerine P3'ün gerçek
 * DB-kayıtlı/bakiyeli bot mimarisinden (services/bot.js) BİLİNÇLİ olarak
 * ayrı: burada hiçbir User kaydı, gerçek bahis ya da bakiye değişimi
 * OLMUYOR. Yalnızca `addRecentWinner()` çağrılıyor — yani gerçek kazananlarla
 * (routes/inhouse.js → notifyIfWin) TAMAMEN AYNI, zaten var olan mekanizma
 * üzerinden `winners:new` socket event'i yayınlanıyor. Client tarafında
 * (RecentWinnersTicker/WinnersPanel) hiçbir değişiklik gerekmiyor.
 *
 * "Oyuncu sayısı aralığı" (poolMin–poolMax): her N dakikada bir yeniden
 * zarlanan bir isim havuzu büyüklüğü — kullanıcıların "giriş/çıkış yapması"
 * illüzyonu için havuz periyodik olarak yeniden üretiliyor, sabit kalmıyor.
 * Kazanç aralığı ve tetiklenme sıklığı da (intervalMin–intervalMax) sabit
 * değil, her seferinde rastgele — "değişen aralıklarla" isteğine karşılık.
 *
 * Kazanç alanları: Çekirdek (in-house, her zaman açık) + isteğe bağlı
 * Casino oyunları / Bahisler — ikisi de yalnızca ilgili modül
 * (casino-content / betting, bkz. modules/registry.js) sitede AÇIKKEN
 * seçilebilir/etkilidir (kapalı bir modülün "kazananı" gösterilmez).
 */

const CONFIG_KEY = 'fakeWinners.config';

export const DEFAULT_CONFIG = {
  enabled: true,
  poolMin: 200,
  poolMax: 300,
  intervalMinMs: 8_000,
  intervalMaxMs: 45_000,
  amountMin: 500,
  amountMax: 150_000,
  poolRefreshMs: 5 * 60_000, // havuz bu sıklıkla yeniden zarlanır (giriş/çıkış illüzyonu)
  includeCasinoWins: false,  // yalnızca casino-content modülü açıkken etkili
  includeBettingWins: false, // yalnızca betting modülü açıkken etkili
};

const TR_FIRST_NAMES = [
  'Emre', 'Ayşe', 'Mert', 'Burak', 'Zeynep', 'Ahmet', 'Elif', 'Mehmet', 'Fatma', 'Can',
  'Deniz', 'Cem', 'Ece', 'Kerem', 'Selin', 'Onur', 'Berk', 'Yasemin', 'Kaan', 'Gizem',
  'Serkan', 'Hande', 'Barış', 'Nazlı', 'Emir', 'Aslı', 'Tolga', 'Merve', 'Furkan', 'İrem',
  'Volkan', 'Buse', 'Alperen', 'Sena', 'Oğuz', 'Ceren', 'Yusuf', 'Gamze', 'Baran', 'Melis',
];
const TR_INITIALS = 'ABCDEFGHIJKLMNOPRSTUVYZ'.split('');

const INHOUSE_GAME_TITLES = {
  crash: 'Crash', mines: 'Mines', plinko: 'Plinko', dice: 'Dice', limbo: 'Limbo',
  crazywheel: 'Crazy Wheel', roulette: 'Roulette', blackjack: 'Blackjack', baccarat: 'Baccarat',
  keno: 'Keno', hilo: 'HiLo', dragontiger: 'Dragon Tiger', videopoker: 'Video Poker',
};
const INHOUSE_GAME_IDS = Object.keys(INHOUSE_GAME_TITLES);

// HomePage.jsx'teki IGAMES_PROVIDER_IDS ile TUTARLI — yalnızca lisanslı/
// gerçek katalogla bağlı sağlayıcılar (bkz. o dosyadaki T5 varlık denetimi
// notu). Fake casino kazananları da bu allowlist dışına çıkmaz.
const IGAMES_PROVIDER_IDS = [1, 15];
const CASINO_POOL_TTL_MS = 30 * 60_000;
let casinoGamesCache = [];
let casinoGamesCacheAt = 0;

// Bahis kazançları artık gerçek canlı etkinliklere bağlı (kozmetik olsa da
// maç bitmeden "kazanan" göstermek anlamsız — maç bitmeden kazanan/kaybeden
// belli olmaz). Bir tur "betting" alanını seçtiğinde hemen bir kazanan
// YAYINLANMAZ — o an canlı olan rastgele bir etkinlik için `pendingBettingWins`
// sayacı artırılır; etkinlik gerçekten bitince (bkz. betGrading.js
// autoSettleFinishedEvent → releaseBettingWinsForEvent) o ana kadar
// biriken tüm kazananlar TEK SEFERDE, etkinlik adıyla (market karıştırmadan)
// yayınlanır.
const pendingBettingWins = new Map(); // eventId(string) -> count

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomName(usedNames) {
  let name;
  let attempts = 0;
  do {
    const first = TR_FIRST_NAMES[randomInt(0, TR_FIRST_NAMES.length - 1)];
    const initial = TR_INITIALS[randomInt(0, TR_INITIALS.length - 1)];
    name = `${first} ${initial}.`;
    attempts += 1;
  } while (usedNames.has(name) && attempts < 20);
  return name;
}

let pool = [];
let config = { ...DEFAULT_CONFIG };
let fireTimer = null;
let refreshTimer = null;

export async function loadConfig() {
  try {
    const row = await Setting.findOne({ key: CONFIG_KEY }).lean();
    config = row?.value ? { ...DEFAULT_CONFIG, ...JSON.parse(row.value) } : { ...DEFAULT_CONFIG };
  } catch {
    config = { ...DEFAULT_CONFIG }; // DB okunamazsa varsayılanla ayakta kal
  }
  return config;
}

export async function saveConfig(updates, adminId) {
  config = { ...config, ...updates };
  await Setting.findOneAndUpdate(
    { key: CONFIG_KEY },
    { key: CONFIG_KEY, value: JSON.stringify(config), updatedBy: adminId },
    { upsert: true },
  );
  regeneratePool(); // yeni min/max hemen etkili olsun
  return config;
}

export function getConfig() {
  return config;
}

export function getPoolSize(tenantId = null) {
  if (getTenancyMode() === 'multi') return 0;
  const fallback = getDefaultTenantId();
  if (fallback && tenantId && String(fallback) !== String(tenantId)) return 0;
  return pool.length;
}

export function regeneratePool(tenantId = getDefaultTenantId()) {
  const size = randomInt(config.poolMin, config.poolMax);
  const used = new Set();
  const next = [];
  for (let i = 0; i < size; i++) {
    const name = randomName(used);
    used.add(name);
    next.push(name);
  }
  pool = next;

  // Havuz büyüklüğü değişti — bağlı client'lara "çevrimiçi kullanıcı"
  // sayısını hemen güncelle (services/onlineCount.js'ten import ETMİYORUZ:
  // o dosya getPoolSize() için bu dosyayı import ediyor, döngüsel import'tan
  // kaçınmak için formül burada kısaca tekrarlanıyor).
  const io = getIO();
  if (!io) return;
  const room = clientsRoom(tenantId);
  const roomSize = room ? io.sockets?.adapter?.rooms?.get(room)?.size ?? 0 : io.engine?.clientsCount ?? 0;
  // Local clients only, like services/onlineCount.js (each instance knows only its own connections).
  publishToTenant('online:count', { count: roomSize + pool.length }, { tenantId, io, local: true });
}

/** Oyunun tipik bahis ölçeğine göre kabaca inandırıcı bir kazanç üretir. */
function randomAmount() {
  // Düz uniform yerine hafif logaritmik dağılım — çoğu kazanç orta bantta,
  // ara sıra "büyük vuruş" görünsün (45k–125k gibi).
  const t = Math.random() ** 2; // 0'a yakın daha olası
  const amount = config.amountMin + t * (config.amountMax - config.amountMin);
  return Math.round(amount / 5) * 5; // 5'e yuvarla, "525,00" gibi doğal bir sayı
}

function fireInhouseWin() {
  const username = pool[randomInt(0, pool.length - 1)];
  const gameId = INHOUSE_GAME_IDS[randomInt(0, INHOUSE_GAME_IDS.length - 1)];
  addRecentWinner({
    tenantId: getDefaultTenantId(),
    isSynthetic: true,
    username,
    gameId: `inhouse-${gameId}`,
    gameTitle: INHOUSE_GAME_TITLES[gameId],
    amount: randomAmount(),
    currency: DEFAULT_CURRENCY_CODE,
  });
}

/** 30dk TTL'li basit bellek-içi cache — Igames erişilemezse mevcut (belki boş) cache ile devam eder. */
async function getCasinoGamesPool() {
  if (casinoGamesCache.length && Date.now() - casinoGamesCacheAt < CASINO_POOL_TTL_MS) return casinoGamesCache;
  try {
    const agg = await getActiveCasinoAggregator();
    if (typeof agg.getGames !== 'function') return casinoGamesCache;
    const lists = await Promise.all(IGAMES_PROVIDER_IDS.map(async id => {
      const result = await agg.getGames(id, 'tr');
      return Array.isArray(result?.data?.data) ? result.data.data : [];
    }));
    const flat = lists.flat().filter(g => g.launch_enable !== false);
    if (flat.length) {
      casinoGamesCache = flat;
      casinoGamesCacheAt = Date.now();
    }
  } catch {
    // Igames erişilemezse mevcut cache (boş olabilir) korunur, fireCasinoWin fallback yapar.
  }
  return casinoGamesCache;
}

async function fireCasinoWin() {
  const games = await getCasinoGamesPool();
  if (games.length === 0) return fireInhouseWin(); // Igames erişilemezse çekirdeğe düş
  const username = pool[randomInt(0, pool.length - 1)];
  const game = games[randomInt(0, games.length - 1)];
  addRecentWinner({
    tenantId: getDefaultTenantId(),
    isSynthetic: true,
    username,
    gameId: `igames-${game.game_code}`,
    gameTitle: game.game_name,
    image: game.game_image_narrow || game.game_image || null,
    amount: randomAmount(),
    currency: DEFAULT_CURRENCY_CODE,
  });
}

/** Rastgele canlı bir etkinlik seçip o etkinlik için bekleyen kazanan sayacını artırır. */
async function queueBettingWin() {
  const [live] = await Event.aggregate([
    { $match: { status: 'live' } },
    { $sample: { size: 1 } },
    { $project: { _id: 1 } },
  ]);
  if (!live) return fireInhouseWin(); // şu an hiç canlı etkinlik yok — çekirdeğe düş
  const key = String(live._id);
  pendingBettingWins.set(key, (pendingBettingWins.get(key) ?? 0) + 1);
}

/**
 * Bir etkinlik bittiğinde (betGrading.js#autoSettleFinishedEvent) çağrılır —
 * o etkinlik için o ana kadar biriken tüm bekleyen kazananları TEK SEFERDE
 * yayınlar. Market/pazar bilgisi KARIŞTIRILMAZ — yalnızca etkinlik adı
 * ("Ev Sahibi - Deplasman") gösterilir; kapak görseli yok, client tarafı
 * (`winnerImage`/WinnersPanel/RecentWinnersTicker) `gameId` "bet-" önekini
 * görünce jenerik bir ikon gösterir.
 */
export function releaseBettingWinsForEvent(event) {
  const key = String(event._id);
  const count = pendingBettingWins.get(key);
  if (!count) return;
  pendingBettingWins.delete(key);
  if (pool.length === 0) return;

  const eventTitle = `${event.homeTeam?.name ?? ''} - ${event.awayTeam?.name ?? ''}`;
  for (let i = 0; i < count; i++) {
    const username = pool[randomInt(0, pool.length - 1)];
    addRecentWinner({
      tenantId: getDefaultTenantId(),
      isSynthetic: true,
      username,
      gameId: `bet-${key}`,
      gameTitle: eventTitle,
      amount: randomAmount(),
      currency: DEFAULT_CURRENCY_CODE,
    });
  }
}

export async function fireFakeWin() {
  if (!config.enabled || pool.length === 0) return;

  const areas = ['core'];
  if (config.includeCasinoWins && await isModuleUsable('casino-content')) areas.push('casino');
  if (config.includeBettingWins && await isModuleUsable('betting')) areas.push('betting');
  const area = areas[randomInt(0, areas.length - 1)];

  if (area === 'casino') return fireCasinoWin();
  if (area === 'betting') return queueBettingWin();
  return fireInhouseWin();
}

function scheduleNextFire() {
  const delay = randomInt(config.intervalMinMs, config.intervalMaxMs);
  fireTimer = setTimeout(() => {
    fireFakeWin().catch(e => console.error('[fakeWinners] error:', e.message));
    scheduleNextFire();
  }, delay);
}

/** server.js açılışında bir kez çağrılır. */
export async function startFakeWinnersScheduler() {
  if (getTenancyMode() === 'multi') return;
  await loadConfig();
  regeneratePool();
  scheduleNextFire();
  refreshTimer = setInterval(regeneratePool, config.poolRefreshMs);
}

export function stopFakeWinnersScheduler() {
  clearTimeout(fireTimer);
  clearInterval(refreshTimer);
}
