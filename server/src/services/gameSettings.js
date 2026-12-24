import GameSettings from '../models/GameSettings.js';
import { createError } from '../middleware/error.js';

/**
 * RTP cap (platform-wide, every tenant and operator): a game setting that lets the analytic RTP
 * reach 99 % is refused with `400 RTP_EXCEEDS_CAP`, the code the in-house provider's operator
 * route answers with. Two layers, one rule:
 *
 * 1. Field bounds. The `min`/`max` of every RTP-affecting field in `models/GameSettings.js` keeps
 *    the RTP below the cap on its own (house-edge fields by their minimum, payout fields by their
 *    maximum). A write outside them is refused before anything is read; the RTP side answers
 *    `RTP_EXCEEDS_CAP`, the other side `INVALID_RANGE`.
 * 2. Analytic RTP. The paytables and exact probabilities belong to the optional in-house provider
 *    (`math/rtpCaps.js`, `assertRtpCap`). When it is installed, the merged settings (stored values
 *    plus the write) must keep its computed RTP below 99 %, so CORE and the provider compute the
 *    same number. Without the provider there are no in-house games to play and layer 1 applies.
 */
export const RTP_CAP_ERROR_CODE = 'RTP_EXCEEDS_CAP';

let rtpCaps = null;
try {
  rtpCaps = await import('../premium/inhouse-provider/math/rtpCaps.js');
} catch (error) {
  // The in-house provider is not installed in this checkout; a broken installed module still fails.
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

/** Whether the provider's analytic RTP check is available (the in-house provider is installed). */
export function analyticRtpCapAvailable() {
  return rtpCaps !== null;
}

// Lower value = higher RTP for house-edge fields; higher value = higher RTP for payout fields.
const RTP_RAISED_BY_LOWER = /HouseEdgePercent$/;
const RTP_RAISED_BY_HIGHER = /(PayoutFactor|PayoutScale|PayoutMult|Multiplier|Mult|MaxPayout)$/;

/** Schema bounds `{ lo, hi }` of a numeric GameSettings field, or null when it has none. */
export function gameSettingBounds(field) {
  const path = GameSettings.schema.path(field);
  if (!path || path.instance !== 'Number') return null;
  const { min: lo, max: hi } = path.options;
  if (lo === undefined && hi === undefined) return null;
  return { lo, hi };
}

/** Refuse a write whose numeric fields leave their schema bounds (layer 1 above). */
function assertFieldBounds(updateData) {
  for (const [field, raw] of Object.entries(updateData)) {
    const bounds = gameSettingBounds(field);
    if (!bounds) continue;
    const { lo, hi } = bounds;
    const range = hi === undefined ? `en az ${lo}` : `${lo}-${hi}`;
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (raw === null || raw === '' || typeof raw === 'boolean' || !Number.isFinite(value)) {
      throw createError(400, 'INVALID_RANGE', `${field} sayı olmalı (${range})`);
    }
    const belowLo = lo !== undefined && value < lo;
    const aboveHi = hi !== undefined && value > hi;
    if (!belowLo && !aboveHi) continue;
    const raisesRtp = (belowLo && RTP_RAISED_BY_LOWER.test(field)) || (aboveHi && RTP_RAISED_BY_HIGHER.test(field));
    if (raisesRtp) {
      throw createError(400, RTP_CAP_ERROR_CODE, `${field} (${value}) RTP tavanını (%99) aşar; izin verilen aralık ${range}`);
    }
    throw createError(400, 'INVALID_RANGE', `${field} ${range} aralığında olmalı`);
  }
}

/** Refuse a write whose merged settings reach the analytic RTP cap (layer 2 above). */
function assertAnalyticRtpCap(gameId, settings, updateData) {
  if (!rtpCaps) return;
  const stored = typeof settings?.toObject === 'function' ? settings.toObject() : { ...(settings || {}) };
  try {
    rtpCaps.assertRtpCap(gameId, { ...stored, ...updateData }, updateData);
  } catch (error) {
    if (error?.code === RTP_CAP_ERROR_CODE || error?.code === 'INVALID_RANGE') {
      throw createError(400, error.code, error.message);
    }
    throw error;
  }
}

/**
 * Initialize default game settings if not exist
 */
export async function initDefaultGameSettings() {
  const games = [
    {
      gameId: 'inhouse-crash',
      gameTitle: 'Crash',
      crashHouseEdgePercent: 3,
      crashMinBet: 1,
      crashMaxBet: 50000,
      crashAutoCashoutEnabled: true,
      crashTickMs: 100,
      crashWaitMs: 6000,
      crashShowMs: 3000,
    },
    {
      gameId: 'inhouse-roulette',
      gameTitle: 'European Roulette',
      rouletteHouseEdgePercent: 2.7,
      rouletteMinBet: 1,
      rouletteMaxBet: 50000,
      rouletteMaxPayout: 36,
      rouletteWaitMs: 5000,
      rouletteSpinMs: 4800,
      rouletteResultMs: 3000,
    },
    {
      gameId: 'inhouse-mines',
      gameTitle: 'Mines',
      minesPayoutFactor: 0.97,
      minesMinBet: 1,
      minesMaxBet: 50000,
    },
    {
      gameId: 'inhouse-dice',
      gameTitle: 'Dice',
      dicePayoutFactor: 97,
      diceMinBet: 1,
      diceMaxBet: 50000,
    },
    {
      gameId: 'inhouse-limbo',
      gameTitle: 'Limbo',
      limboHouseEdgePercent: 3,
      limboMinBet: 1,
      limboMaxBet: 50000,
    },
    {
      gameId: 'inhouse-hilo',
      gameTitle: 'Hi-Lo',
      hiloPayoutFactor: 0.97,
      hiloMinBet: 1,
      hiloMaxBet: 50000,
    },
    {
      gameId: 'inhouse-dragontiger',
      gameTitle: 'Dragon Tiger',
      dragonTigerWinMultiplier: 2,
      dragonTigerTieMultiplier: 13,
      dragonTigerTiePushMultiplier: 0.5,
      dragonTigerMinBet: 1,
      dragonTigerMaxBet: 50000,
    },
    {
      gameId: 'inhouse-plinko',
      gameTitle: 'Plinko',
      plinkoPayoutScale: 1.0,
      plinkoMinBet: 1,
      plinkoMaxBet: 50000,
    },
    {
      gameId: 'inhouse-keno',
      gameTitle: 'Keno',
      kenoPayoutScale: 1.0,
      kenoMinBet: 1,
      kenoMaxBet: 50000,
    },
    {
      gameId: 'inhouse-baccarat',
      gameTitle: 'Baccarat',
      baccaratBankerMultiplier: 1.95,
      baccaratPlayerMultiplier: 2,
      baccaratTieMultiplier: 9,
      baccaratMinBet: 1,
      baccaratMaxBet: 50000,
    },
    {
      gameId: 'inhouse-blackjack',
      gameTitle: 'Blackjack',
      blackjackPayoutMult: 2.5,
      blackjackWinMult: 2,
      dealerHitsSoft17: true,
      blackjackMinBet: 1,
      blackjackMaxBet: 50000,
    },
    {
      gameId: 'inhouse-videopoker',
      gameTitle: 'Video Poker',
      vpRoyalFlushMult: 800,
      vpStraightFlushMult: 50,
      vpFourKindMult: 25,
      vpFullHouseMult: 9,
      vpFlushMult: 6,
      vpStraightMult: 4,
      vpThreeKindMult: 3,
      vpTwoPairMult: 2,
      vpJacksOrBetterMult: 1,
      vpMinBet: 1,
      vpMaxBet: 50000,
    },
    {
      // Coin Flip (14. oyun) — ONAYLI spec (2026-10-09): RTP %98.00 (mult 1.96),
      // min 1.00 / max 1.000,00. Matematik tek kaynak: inhouse-provider
      // alt modülündeki math/coinflipMath.js (engine buradan import eder).
      gameId: 'inhouse-coinflip',
      gameTitle: 'Coin Flip',
      coinflipPayoutMult: 1.96,
      coinflipMinBet: 1,
      coinflipMaxBet: 1000,
    },
    {
      // King of Money (15. oyun, 6x5 yuvarlanma slot'u). MÜHÜRLÜ: ödeme matematiği
      // provider math/kingOfMoneyMath.js sabitlerinde (lk-rev1, measured RTP
      // %95.878 ±0.107); burada yalnız bet aralığı + aç/kapat — RTP knobu TANIMSIZ.
      gameId: 'inhouse-kingofmoney',
      gameTitle: 'King of Money',
      kingofmoneyMinBet: 0.20,
      kingofmoneyMaxBet: 100,
    },
    {
      // Crazy Wheel (16 dilimli ağırlık çarkı) — Wheel'in yerini aldı, aynı sayı
      // (15.). ONAYLI spec (2026-11-02): RTP %90.00 kapalı formda KESİN, min 1 /
      // max 1000, ayrı max-win cap YOK (round tavanı 25 × maxBet = 25.000).
      // MÜHÜRLÜ: ödeme tablosu provider math/crazyWheelMath.js sabitlerinde —
      // burada yalnız bet aralığı + aç/kapat, RTP knobu TANIMSIZ.
      gameId: 'inhouse-crazywheel',
      gameTitle: 'Crazy Wheel',
      crazywheelMinBet: 1,
      crazywheelMaxBet: 1000,
    },
  ];

  // find+create yerine atomik upsert: eşzamanlı çağrılar (crashGame.js ve
  // rouletteGame.js her ikisi de ilk turda bu fonksiyonu tetikleyebilir)
  // yarış durumunda çift kayıt oluşturmasın.
  for (const game of games) {
    const { gameId, ...defaults } = game;
    await GameSettings.updateOne(
      { gameId },
      { $setOnInsert: { gameId, ...defaults } },
      { upsert: true }
    );
  }
}

/**
 * Get game settings for a specific game
 */
export async function getGameSettings(gameId) {
  const settings = await GameSettings.findOne({ gameId });
  if (!settings) {
    await initDefaultGameSettings();
    return await GameSettings.findOne({ gameId });
  }
  return settings;
}

/**
 * Get all game settings (admin)
 *
 * initDefaultGameSettings() idempotent/atomik upsert olduğu için burada
 * her çağrıda tekrar tetiklemek güvenli — aksi halde admin paneli, henüz
 * hiç oynanmamış bir oyunun (dolayısıyla lazy-seed ile hiç DB kaydı
 * oluşmamış) ayarlarını hiç göstermezdi.
 */
export async function getAllGameSettings() {
  await initDefaultGameSettings();
  return GameSettings.find({}).sort({ gameId: 1 });
}

/**
 * Update game settings (admin)
 */
export async function updateGameSettings(gameId, updates, adminId, options = {}) {
  const { session = null, reason = '' } = options;

  const allowedFields = [
    // Crash
    'crashHouseEdgePercent', 'crashMinBet', 'crashMaxBet',
    'crashAutoCashoutEnabled', 'crashTickMs', 'crashWaitMs', 'crashShowMs',
    // Roulette
    'rouletteHouseEdgePercent', 'rouletteMinBet', 'rouletteMaxBet',
    'rouletteMaxPayout', 'rouletteWaitMs', 'rouletteSpinMs', 'rouletteResultMs',
    // Mines
    'minesPayoutFactor', 'minesMinBet', 'minesMaxBet',
    // Dice
    'dicePayoutFactor', 'diceMinBet', 'diceMaxBet',
    // Limbo
    'limboHouseEdgePercent', 'limboMinBet', 'limboMaxBet',
    // HiLo
    'hiloPayoutFactor', 'hiloMinBet', 'hiloMaxBet',
    // Dragon Tiger
    'dragonTigerWinMultiplier', 'dragonTigerTieMultiplier', 'dragonTigerTiePushMultiplier',
    'dragonTigerMinBet', 'dragonTigerMaxBet',
    // Plinko
    'plinkoPayoutScale', 'plinkoMinBet', 'plinkoMaxBet',
    // Keno
    'kenoPayoutScale', 'kenoMinBet', 'kenoMaxBet',
    // Baccarat
    'baccaratBankerMultiplier', 'baccaratPlayerMultiplier', 'baccaratTieMultiplier',
    'baccaratMinBet', 'baccaratMaxBet',
    // Blackjack
    'blackjackPayoutMult', 'blackjackWinMult', 'dealerHitsSoft17',
    'blackjackMinBet', 'blackjackMaxBet',
    // Video Poker
    'vpRoyalFlushMult', 'vpStraightFlushMult', 'vpFourKindMult', 'vpFullHouseMult',
    'vpFlushMult', 'vpStraightMult', 'vpThreeKindMult', 'vpTwoPairMult', 'vpJacksOrBetterMult',
    'vpMinBet', 'vpMaxBet',
    // Coin Flip — RTP = 0.5 × mult (kazanma olasılığı sabit %50)
    'coinflipPayoutMult', 'coinflipMinBet', 'coinflipMaxBet',
    // King of Money — mühürlü: yalnız bet aralığı (RTP knobu TANIMSIZ)
    'kingofmoneyMinBet', 'kingofmoneyMaxBet',
    // Crazy Wheel — mühürlü: yalnız bet aralığı (RTP knobu TANIMSIZ)
    'crazywheelMinBet', 'crazywheelMaxBet',
    // Common
    'isActive',
  ];

  const updateData = Object.fromEntries(
    Object.entries(updates).filter(([k]) => allowedFields.includes(k))
  );

  if (Object.keys(updateData).length === 0) {
    throw createError(400, 'NO_VALID_FIELDS', 'Güncellenecek geçerli alan yok');
  }

  if (updateData.crashMinBet !== undefined && updateData.crashMinBet <= 0) {
    throw createError(400, 'INVALID_RANGE', 'Min bet pozitif olmalı');
  }
  if (updateData.crashMaxBet !== undefined && updateData.crashMaxBet < (updateData.crashMinBet || 0)) {
    throw createError(400, 'INVALID_RANGE', 'Max bet min betten büyük olmalı');
  }

  // Mines/Dice/Limbo/HiLo/Dragon Tiger — minBet/maxBet çapraz kontrolü (şemanın
  // ifade edemediği max >= min kısıtı). Tekil alan aralıkları (house edge, ödeme
  // çarpanları, Coin Flip 1.8-1.96 dahil) şemadan assertFieldBounds ile gelir.
  for (const prefix of ['mines', 'dice', 'limbo', 'hilo', 'dragonTiger', 'plinko', 'keno', 'baccarat', 'blackjack', 'vp', 'coinflip', 'kingofmoney', 'crazywheel']) {
    const minKey = `${prefix}MinBet`;
    const maxKey = `${prefix}MaxBet`;
    if (updateData[minKey] !== undefined && updateData[minKey] <= 0) {
      throw createError(400, 'INVALID_RANGE', 'Min bet pozitif olmalı');
    }
    if (updateData[maxKey] !== undefined && updateData[maxKey] < (updateData[minKey] || 0)) {
      throw createError(400, 'INVALID_RANGE', 'Max bet min betten büyük olmalı');
    }
  }

  assertFieldBounds(updateData);

  const settings = await GameSettings.findOne({ gameId }).session(session);
  if (!settings) throw createError(404, 'NOT_FOUND', 'Oyun ayarları bulunamadı');
  assertAnalyticRtpCap(gameId, settings, updateData);

  // Build change log
  const changes = [];
  for (const [key, newValue] of Object.entries(updateData)) {
    if (settings[key] !== newValue) {
      changes.push({
        field: key,
        oldValue: settings[key],
        newValue,
        changedBy: adminId,
        changedAt: new Date(),
        reason,
      });
    }
  }

  // Apply updates
  Object.assign(settings, updateData);
  settings.updatedBy = adminId;
  settings.updatedAt = new Date();
  settings.changeLog.push(...changes);
  await settings.save({ session });

  return { settings, changes };
}

/**
 * Operatör-bazlı Crash ayarı (bkz. server/src/provider/). Eski parametresiz
 * getCrashSettings() kaldırıldı — crashGame.js artık singleton değil, her
 * operatörün kendi izole GameSettings dokümanını kullanıyor (bkz.
 * models/GameSettings.js'teki operatorId + partial unique index çifti).
 * Yoksa Crash'in varsayılan değerleriyle (initDefaultGameSettings'teki
 * 'inhouse-crash' şablonuyla birebir) o operatöre özel lazy-seed yapılır.
 */
const OPERATOR_GAME_DEFAULTS = {
  'inhouse-crash': {
    gameTitle: 'Crash',
    crashHouseEdgePercent: 3,
    crashMinBet: 1,
    crashMaxBet: 50000,
    crashAutoCashoutEnabled: true,
    crashTickMs: 100,
    crashWaitMs: 6000,
    crashShowMs: 3000,
  },
  'inhouse-roulette': {
    gameTitle: 'European Roulette',
    rouletteHouseEdgePercent: 2.7,
    rouletteMinBet: 1,
    rouletteMaxBet: 50000,
    rouletteMaxPayout: 36,
    rouletteWaitMs: 5000,
    rouletteSpinMs: 4800,
    rouletteResultMs: 3000,
  },
  'inhouse-mines': {
    gameTitle: 'Mines',
    minesPayoutFactor: 0.97,
    minesMinBet: 1,
    minesMaxBet: 50000,
  },
  'inhouse-dice': {
    gameTitle: 'Dice',
    dicePayoutFactor: 97,
    diceMinBet: 1,
    diceMaxBet: 50000,
  },
  'inhouse-limbo': {
    gameTitle: 'Limbo',
    limboHouseEdgePercent: 3,
    limboMinBet: 1,
    limboMaxBet: 50000,
  },
  'inhouse-hilo': {
    gameTitle: 'Hi-Lo',
    hiloPayoutFactor: 0.97,
    hiloMinBet: 1,
    hiloMaxBet: 50000,
  },
  'inhouse-dragontiger': {
    gameTitle: 'Dragon Tiger',
    dragonTigerWinMultiplier: 2,
    dragonTigerTieMultiplier: 13,
    dragonTigerTiePushMultiplier: 0.5,
    dragonTigerMinBet: 1,
    dragonTigerMaxBet: 50000,
  },
  'inhouse-plinko': {
    gameTitle: 'Plinko',
    plinkoPayoutScale: 1.0,
    plinkoMinBet: 1,
    plinkoMaxBet: 50000,
  },
  'inhouse-keno': {
    gameTitle: 'Keno',
    kenoPayoutScale: 1.0,
    kenoMinBet: 1,
    kenoMaxBet: 50000,
  },
  'inhouse-baccarat': {
    gameTitle: 'Baccarat',
    baccaratBankerMultiplier: 1.95,
    baccaratPlayerMultiplier: 2,
    baccaratTieMultiplier: 9,
    baccaratMinBet: 1,
    baccaratMaxBet: 50000,
  },
  'inhouse-blackjack': {
    gameTitle: 'Blackjack',
    blackjackPayoutMult: 2.5,
    blackjackWinMult: 2,
    dealerHitsSoft17: true,
    blackjackMinBet: 1,
    blackjackMaxBet: 50000,
  },
  'inhouse-videopoker': {
    gameTitle: 'Video Poker',
    vpRoyalFlushMult: 800,
    vpStraightFlushMult: 50,
    vpFourKindMult: 25,
    vpFullHouseMult: 9,
    vpFlushMult: 6,
    vpStraightMult: 4,
    vpThreeKindMult: 3,
    vpTwoPairMult: 2,
    vpJacksOrBetterMult: 1,
    vpMinBet: 1,
    vpMaxBet: 50000,
  },
  // ONAYLI spec (2026-10-09): RTP %98.00 (çarpan 1.96), min 1.00 / max 1.000,00
  'inhouse-coinflip': {
    gameTitle: 'Coin Flip',
    coinflipPayoutMult: 1.96,
    coinflipMinBet: 1,
    coinflipMaxBet: 1000,
  },
  // King of Money — mühürlü matematik (math/kingOfMoneyMath.js), yalnız bet aralığı
  // + isActive; 0.20–100. Ödeme alanı BİLEREK yok.
  'inhouse-kingofmoney': {
    gameTitle: 'King of Money',
    kingofmoneyMinBet: 0.20,
    kingofmoneyMaxBet: 100,
  },
  // Crazy Wheel — Wheel'in yerine geçti; mühürlü matematik
  // (math/crazyWheelMath.js), yalnız bet aralığı + isActive; 1–1000.
  // Ödeme alanı BİLEREK yok.
  'inhouse-crazywheel': {
    gameTitle: 'Crazy Wheel',
    crazywheelMinBet: 1,
    crazywheelMaxBet: 1000,
  },
};

/** operatorId + gameId scoped ayar — yoksa o oyunun varsayılanlarıyla lazy-seed. */
async function getOperatorGameSettings(operatorId, gameId) {
  const existing = await GameSettings.findOne({ operatorId, gameId });
  if (existing) return existing;

  const defaults = OPERATOR_GAME_DEFAULTS[gameId];
  await GameSettings.updateOne(
    { operatorId, gameId },
    { $setOnInsert: { operatorId, gameId, ...defaults } },
    { upsert: true },
  );
  return GameSettings.findOne({ operatorId, gameId });
}

export async function getCrashSettingsForOperator(operatorId) {
  return getOperatorGameSettings(operatorId, 'inhouse-crash');
}

export async function getRouletteSettingsForOperator(operatorId) {
  return getOperatorGameSettings(operatorId, 'inhouse-roulette');
}

/** Jenerik operatör-bazlı ayar erişimi — HTTP oyun motoru (provider/services/instantGameEngine.js,
 *  sessionGameEngine.js) bunu kullanır. gameId TAM DB formatında olmalı (ör. 'inhouse-dice'). */
export async function getGameSettingsForOperator(operatorId, gameId) {
  return getOperatorGameSettings(operatorId, gameId);
}

// minKey/maxKey: her oyunun min/max bahis alan adları — jenerik çapraz
// doğrulama (max >= min) ve jenerik bahis-aralığı kontrolü (instantGameEngine.js)
// için. Tekil alan aralıkları (house edge, ödeme çarpanları) burada değil,
// şemada (models/GameSettings.js) durur ve assertFieldBounds ile doğrulanır.
const GAME_FIELD_META = {
  'inhouse-crash':       { minKey: 'crashMinBet', maxKey: 'crashMaxBet' },
  'inhouse-roulette':    { minKey: 'rouletteMinBet', maxKey: 'rouletteMaxBet' },
  'inhouse-mines':       { minKey: 'minesMinBet', maxKey: 'minesMaxBet' },
  'inhouse-dice':        { minKey: 'diceMinBet', maxKey: 'diceMaxBet' },
  'inhouse-limbo':       { minKey: 'limboMinBet', maxKey: 'limboMaxBet' },
  'inhouse-hilo':        { minKey: 'hiloMinBet', maxKey: 'hiloMaxBet' },
  'inhouse-dragontiger': { minKey: 'dragonTigerMinBet', maxKey: 'dragonTigerMaxBet' },
  'inhouse-plinko':      { minKey: 'plinkoMinBet', maxKey: 'plinkoMaxBet' },
  'inhouse-keno':        { minKey: 'kenoMinBet', maxKey: 'kenoMaxBet' },
  'inhouse-baccarat':    { minKey: 'baccaratMinBet', maxKey: 'baccaratMaxBet' },
  'inhouse-blackjack':   { minKey: 'blackjackMinBet', maxKey: 'blackjackMaxBet' },
  'inhouse-videopoker':  { minKey: 'vpMinBet', maxKey: 'vpMaxBet' },
  'inhouse-coinflip':    { minKey: 'coinflipMinBet', maxKey: 'coinflipMaxBet' },
  // MÜHÜR: ödeme alanı BİLEREK YOK — kingofmoney'nin ödemesi
  // math/kingOfMoneyMath.js sabitlerinde mühürlü (lk-rev1, ölçülen RTP o sabitlerle geçerli).
  'inhouse-kingofmoney':    { minKey: 'kingofmoneyMinBet', maxKey: 'kingofmoneyMaxBet' },
  // MÜHÜR: aynı sebep — crazyWheelMath.js sabitleri; provider'ın
  // instantGameEngine'i bu iki alanı okuyamazsa GAME_LIMITS_UNCONFIGURED ile
  // fail-CLOSED verir (503), para hareketi olmaz.
  'inhouse-crazywheel':     { minKey: 'crazywheelMinBet', maxKey: 'crazywheelMaxBet' },
};

export function getGameFieldMeta(gameId) {
  return GAME_FIELD_META[gameId];
}

const OPERATOR_ALLOWED_FIELDS = {
  'inhouse-crash': [
    'crashHouseEdgePercent', 'crashMinBet', 'crashMaxBet',
    'crashAutoCashoutEnabled', 'crashTickMs', 'crashWaitMs', 'crashShowMs', 'isActive',
  ],
  'inhouse-roulette': [
    'rouletteHouseEdgePercent', 'rouletteMinBet', 'rouletteMaxBet',
    'rouletteMaxPayout', 'rouletteWaitMs', 'rouletteSpinMs', 'rouletteResultMs', 'isActive',
  ],
  'inhouse-mines': ['minesPayoutFactor', 'minesMinBet', 'minesMaxBet', 'isActive'],
  'inhouse-dice': ['dicePayoutFactor', 'diceMinBet', 'diceMaxBet', 'isActive'],
  'inhouse-limbo': ['limboHouseEdgePercent', 'limboMinBet', 'limboMaxBet', 'isActive'],
  'inhouse-hilo': ['hiloPayoutFactor', 'hiloMinBet', 'hiloMaxBet', 'isActive'],
  'inhouse-dragontiger': [
    'dragonTigerWinMultiplier', 'dragonTigerTieMultiplier', 'dragonTigerTiePushMultiplier',
    'dragonTigerMinBet', 'dragonTigerMaxBet', 'isActive',
  ],
  'inhouse-plinko': ['plinkoPayoutScale', 'plinkoMinBet', 'plinkoMaxBet', 'isActive'],
  'inhouse-keno': ['kenoPayoutScale', 'kenoMinBet', 'kenoMaxBet', 'isActive'],
  'inhouse-baccarat': [
    'baccaratBankerMultiplier', 'baccaratPlayerMultiplier', 'baccaratTieMultiplier',
    'baccaratMinBet', 'baccaratMaxBet', 'isActive',
  ],
  'inhouse-blackjack': [
    'blackjackPayoutMult', 'blackjackWinMult', 'dealerHitsSoft17',
    'blackjackMinBet', 'blackjackMaxBet', 'isActive',
  ],
  'inhouse-videopoker': [
    'vpRoyalFlushMult', 'vpStraightFlushMult', 'vpFourKindMult', 'vpFullHouseMult',
    'vpFlushMult', 'vpStraightMult', 'vpThreeKindMult', 'vpTwoPairMult', 'vpJacksOrBetterMult',
    'vpMinBet', 'vpMaxBet', 'isActive',
  ],
  'inhouse-coinflip': ['coinflipPayoutMult', 'coinflipMinBet', 'coinflipMaxBet', 'isActive'],
  // Operatör yetkisi = aç/kapat + bet aralığı, BU KADAR (mühür: üç anahtar).
  'inhouse-kingofmoney': ['kingofmoneyMinBet', 'kingofmoneyMaxBet', 'isActive'],
  // Crazy Wheel de mühürlü: operatör yetkisi aç/kapat + bet aralığı, üç anahtar.
  'inhouse-crazywheel': ['crazywheelMinBet', 'crazywheelMaxBet', 'isActive'],
};

function validateOperatorUpdate(gameId, updateData) {
  const meta = GAME_FIELD_META[gameId];
  if (!meta) return;
  const { minKey, maxKey } = meta;
  if (updateData[minKey] !== undefined && updateData[minKey] <= 0) {
    throw createError(400, 'INVALID_RANGE', 'Min bet pozitif olmalı');
  }
  if (updateData[maxKey] !== undefined && updateData[maxKey] < (updateData[minKey] || 0)) {
    throw createError(400, 'INVALID_RANGE', 'Max bet min betten büyük olmalı');
  }
  assertFieldBounds(updateData);
}

/** Operatörün KENDİ RTP/min-max/timing ayarını güncellemesi için (bkz. provider/routes/operatorSettings.js). */
export async function updateOperatorGameSettings(operatorId, gameId, updates, options = {}) {
  const { reason = '' } = options;
  const allowedFields = OPERATOR_ALLOWED_FIELDS[gameId];
  if (!allowedFields) throw createError(400, 'UNKNOWN_GAME', `Bilinmeyen oyun: ${gameId}`);

  const updateData = Object.fromEntries(Object.entries(updates).filter(([k]) => allowedFields.includes(k)));
  if (Object.keys(updateData).length === 0) {
    throw createError(400, 'NO_VALID_FIELDS', 'Güncellenecek geçerli alan yok');
  }
  validateOperatorUpdate(gameId, updateData);

  const settings = await getOperatorGameSettings(operatorId, gameId);
  assertAnalyticRtpCap(gameId, settings, updateData);
  const changes = [];
  for (const [key, newValue] of Object.entries(updateData)) {
    if (settings[key] !== newValue) {
      changes.push({ field: key, oldValue: settings[key], newValue, changedAt: new Date(), reason });
    }
  }
  Object.assign(settings, updateData);
  settings.updatedAt = new Date();
  settings.changeLog.push(...changes);
  await settings.save();
  return { settings, changes };
}

export async function getMinesSettings() {
  return getGameSettings('inhouse-mines');
}

export async function getDiceSettings() {
  return getGameSettings('inhouse-dice');
}

export async function getLimboSettings() {
  return getGameSettings('inhouse-limbo');
}

export async function getHiloSettings() {
  return getGameSettings('inhouse-hilo');
}

export async function getDragonTigerSettings() {
  return getGameSettings('inhouse-dragontiger');
}

export async function getPlinkoSettings() {
  return getGameSettings('inhouse-plinko');
}

export async function getKenoSettings() {
  return getGameSettings('inhouse-keno');
}

export async function getBaccaratSettings() {
  return getGameSettings('inhouse-baccarat');
}

export async function getBlackjackSettings() {
  return getGameSettings('inhouse-blackjack');
}

export async function getVideoPokerSettings() {
  return getGameSettings('inhouse-videopoker');
}