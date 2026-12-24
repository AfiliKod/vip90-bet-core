import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  gameId: { type: String, required: true }, // 'inhouse-crash', 'inhouse-roulette'
  gameTitle: { type: String, required: true },

  // Çok-kiracılı provider mimarisi (bkz. server/src/provider/): null =
  // eski/tek-operatör davranışı (11 oyunun 11'i de bu turda hâlâ null,
  // dokunulmadı). Gerçek bir ObjectId = operatöre özel ayar (şu an sadece
  // Crash için, bkz. premium/inhouse-provider/engine/scripts/migrations/add-operator-to-game-settings.mjs).
  // İKİ ayrı partial unique index aşağıda: biri null-operatorId grubu için
  // eski tekil-gameId davranışını korur, diğeri gerçek operatorId'ler için
  // (operatorId,gameId) ikilisini tekilleştirir — böylece 11 eski oyun hiç
  // etkilenmeden aynı koleksiyonda operatör-bazlı Crash dokümanları yaşayabilir.
  operatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Operator', default: null, index: true },
  
  // RTP cap: every RTP-affecting range below keeps the analytic RTP under 99 % (house-edge fields by their
  // minimum, payout fields by their maximum), the same ranges as the in-house provider's math/rtpCaps.js
  // SETTINGS_RANGES. services/gameSettings.js validates writes against these bounds (RTP_EXCEEDS_CAP).

  // Crash settings (min 2 % house edge keeps the 1.01x target below 99 % RTP)
  crashHouseEdgePercent: { type: Number, default: 20, min: 2, max: 50 }, // %20 = 1 in 5 instant crash
  crashMinBet: { type: Number, default: 1, min: 0.01 },
  crashMaxBet: { type: Number, default: 50000, min: 1 },
  crashAutoCashoutEnabled: { type: Boolean, default: true },
  crashTickMs: { type: Number, default: 100, min: 50 }, // game speed
  crashWaitMs: { type: Number, default: 6000, min: 1000 }, // betting window
  crashShowMs: { type: Number, default: 3000, min: 500 }, // result display
  
  // Roulette settings (min 1.1 % house edge keeps RTP below 99 %)
  rouletteHouseEdgePercent: { type: Number, default: 2.7, min: 1.1, max: 10 }, // European roulette ~2.7%
  rouletteMinBet: { type: Number, default: 1, min: 0.01 },
  rouletteMaxBet: { type: Number, default: 50000, min: 1 },
  rouletteMaxPayout: { type: Number, default: 36, min: 1, max: 36 }, // straight up pays 36:1
  rouletteWaitMs: { type: Number, default: 5000, min: 1000 }, // betting window
  rouletteSpinMs: { type: Number, default: 4800, min: 1000 }, // animation
  rouletteResultMs: { type: Number, default: 3000, min: 500 }, // result display

  // Mines settings — payoutFactor = RTP (0.78 = %78; max 0.989 keeps RTP below 99 %)
  minesPayoutFactor: { type: Number, default: 0.78, min: 0.5, max: 0.989 },
  minesMinBet: { type: Number, default: 1, min: 0.01 },
  minesMaxBet: { type: Number, default: 50000, min: 1 },

  // Dice settings — payoutFactor = RTP (78 = %78, hedeften bağımsız sabit; max 98.9 keeps RTP below 99 %)
  dicePayoutFactor: { type: Number, default: 78, min: 50, max: 98.9 },
  diceMinBet: { type: Number, default: 1, min: 0.01 },
  diceMaxBet: { type: Number, default: 50000, min: 1 },

  // Limbo settings — crashHouseEdgePercent ile birebir aynı mekanizma (min 2 % keeps RTP below 99 %)
  limboHouseEdgePercent: { type: Number, default: 20, min: 2, max: 50 },
  limboMinBet: { type: Number, default: 1, min: 0.01 },
  limboMaxBet: { type: Number, default: 50000, min: 1 },

  // HiLo settings — payoutFactor = RTP (0.78 = %78; max 0.989 keeps RTP below 99 %)
  hiloPayoutFactor: { type: Number, default: 0.78, min: 0.5, max: 0.989 },
  hiloMinBet: { type: Number, default: 1, min: 0.01 },
  hiloMaxBet: { type: Number, default: 50000, min: 1 },

  // Dragon Tiger settings — 3 sabit ödeme oranı (tie push max 0.82 keeps RTP below 99 % at win = 2)
  dragonTigerWinMultiplier: { type: Number, default: 1.6, min: 1.0, max: 2.0 },
  dragonTigerTieMultiplier: { type: Number, default: 13, min: 5, max: 15 },
  dragonTigerTiePushMultiplier: { type: Number, default: 0.5, min: 0, max: 0.82 },
  dragonTigerMinBet: { type: Number, default: 1, min: 0.01 },
  dragonTigerMaxBet: { type: Number, default: 50000, min: 1 },

  // Plinko settings — payoutScale, gerçek çarpan tablosuna (routes/inhouse.js
  // PLINKO_MULT) doğrudan uygulanan çarpan (mult = tabloDeğeri × scale; max 1.02 keeps RTP below 99 %)
  plinkoPayoutScale: { type: Number, default: 1.0, min: 0.5, max: 1.02 },
  plinkoMinBet: { type: Number, default: 1, min: 0.01 },
  plinkoMaxBet: { type: Number, default: 50000, min: 1 },

  // Keno settings — payoutScale, KENO_PAYOUTS tablosuna uygulanır (max 1.02 keeps RTP below 99 %)
  kenoPayoutScale: { type: Number, default: 1.0, min: 0.5, max: 1.02 },
  kenoMinBet: { type: Number, default: 1, min: 0.01 },
  kenoMaxBet: { type: Number, default: 50000, min: 1 },

  // Baccarat settings — 3 bağımsız ödeme çarpanı, mekanik sabit (oyuncu kararı yok; banker/tie caps keep RTP below 99 %)
  baccaratBankerMultiplier: { type: Number, default: 1.7, min: 1.5, max: 1.95 },
  baccaratPlayerMultiplier: { type: Number, default: 1.75, min: 1.5, max: 2.0 },
  baccaratTieMultiplier: { type: Number, default: 8, min: 4, max: 10.4 },
  baccaratMinBet: { type: Number, default: 1, min: 0.01 },
  baccaratMaxBet: { type: Number, default: 50000, min: 1 },

  // Blackjack settings — RTP oyuncu kararına bağlı (Monte Carlo tahmini)
  blackjackPayoutMult: { type: Number, default: 2.0, min: 1.5, max: 2.5 }, // "blackjack" eli
  blackjackWinMult: { type: Number, default: 1.4, min: 1.0, max: 2.0 }, // normal kazanç
  dealerHitsSoft17: { type: Boolean, default: true }, // mevcut canlı davranış
  blackjackMinBet: { type: Number, default: 1, min: 0.01 },
  blackjackMaxBet: { type: Number, default: 50000, min: 1 },

  // Video Poker (Jacks or Better) settings — el tipi başına ödeme çarpanı,
  // RTP oyuncunun tutma kararına bağlı (Monte Carlo tahmini). Tavanlar 9/6 JoB
  // tablosu: hepsi birden tavanda iken RTP %99'un altında kalır.
  vpRoyalFlushMult: { type: Number, default: 656, min: 100, max: 800 },
  vpStraightFlushMult: { type: Number, default: 41, min: 10, max: 50 },
  vpFourKindMult: { type: Number, default: 21, min: 5, max: 25 },
  vpFullHouseMult: { type: Number, default: 7, min: 1, max: 9 },
  vpFlushMult: { type: Number, default: 5, min: 1, max: 6 },
  vpStraightMult: { type: Number, default: 3, min: 1, max: 4 },
  vpThreeKindMult: { type: Number, default: 2.5, min: 0.5, max: 3 },
  vpTwoPairMult: { type: Number, default: 1.5, min: 0.5, max: 2 },
  vpJacksOrBetterMult: { type: Number, default: 0.8, min: 0.5, max: 1 },
  vpMinBet: { type: Number, default: 1, min: 0.01 },
  vpMaxBet: { type: Number, default: 50000, min: 1 },

  // Coin Flip settings — RTP = 0.5 × payoutMult (kazanma olasılığı sabit %50,
  // provably-fair HMAC'dan türetilen tek adil para). ONAYLI spec (2026-10-09):
  // mult 1.96 = RTP %98.00. Sert aralık 1.8-1.96 — TAVAN 2.0 → 1.96 indirildi
  // (Burak onayı 2026-10-22, madde 7 "1.96 olsun hatta"): tavan = default ⇒
  // operatör yalnız AŞAĞI oynayabilir, yazılabilir RTP %90.00–98.00; %100/negatif
  // house-edge vak'ası imkânsız. Bu tavan RTP tavanının (%99, provider'da 1.97)
  // altında; services/gameSettings.js yazmaları bu şema sınırlarıyla doğrular.
  coinflipPayoutMult: { type: Number, default: 1.96, min: 1.8, max: 1.96 },
  coinflipMinBet: { type: Number, default: 1, min: 0.01 },
  coinflipMaxBet: { type: Number, default: 1000, min: 1 },

  // King of Money (provably-fair 6x5 yuvarlanma slot'u, 15. oyun) — MÜHÜRLÜ matematik:
  // paytable/ağırlık/çarpan/FS kuralları provider'ın math/kingOfMoneyMath.js
  // sabitlerinde (lk-rev1), ölçülen RTP %95.878 ±0.107 (300M round) o sabitlerle
  // geçerli. Operatör yetkisi YALNIZ aç/kapat + bet aralığı; payoutMult/paytable
  // benzeri hiçbir RTP knobu bilinçli olarak TANIMSIZ (admin'e açılan her çarpan
  // mührü kırar + yeniden sim ister). Bet aralığı 0.20–100.
  kingofmoneyMinBet: { type: Number, default: 0.20, min: 0.01 },
  kingofmoneyMaxBet: { type: Number, default: 100, min: 1 },

  // Crazy Wheel (16 dilimli ağırlık çarkı, Wheel'in yerine geçti) — MÜHÜRLÜ
  // matematik: paytable/ağırlıklar provider'ın math/crazyWheelMath.js sabitlerinde,
  // RTP %90.00 kapalı formda KESİN (Σ wᵢ·mᵢ / Σwᵢ = 67.5/75). ONAYLI (2026-11-02):
  // bet aralığı 1–1000, ayrı max-win cap YOK → round başına tavan 25 × maxBet.
  // `wheelPayoutScale` BENZERİ bir katsayı bilinçli olarak TANIMSIZ: computeRound
  // settings'ten hiçbir şey okumaz (provider testi bunu kenetler), operatör
  // yetkisi yalnız aç/kapat + bet aralığı.
  crazywheelMinBet: { type: Number, default: 1, min: 0.01 },
  crazywheelMaxBet: { type: Number, default: 1000, min: 1 },

  // Common
  isActive: { type: Boolean, default: true },
  
  // Audit
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  updatedAt: { type: Date, default: Date.now },
  changeLog: [{
    field: String,
    oldValue: mongoose.Schema.Types.Mixed,
    newValue: mongoose.Schema.Types.Mixed,
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    changedAt: { type: Date, default: Date.now },
    reason: String,
  }],
}, { timestamps: true });

// Açık isimler bilerek verildi: eski (tek alanlı, partial OLMAYAN) `gameId_1`
// unique index'iyle aynı ada düşüp MongoDB'de "IndexOptionsConflict" hatası
// almamak için — migration (premium/inhouse-provider/engine/scripts/migrations/add-operator-to-game-settings.mjs)
// eski index'i açıkça DÜŞÜRÜR, bu ikisi onun yerine geçer.
schema.index({ gameId: 1 }, { name: 'gameId_legacy_unique', unique: true, partialFilterExpression: { operatorId: null } });
schema.index({ operatorId: 1, gameId: 1 }, { name: 'operatorId_gameId_unique', unique: true, partialFilterExpression: { operatorId: { $type: 'objectId' } } });

export default mongoose.model('GameSettings', schema);