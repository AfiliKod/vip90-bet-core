import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import GameSettings from '../src/models/GameSettings.js';
import { initDefaultGameSettings, getGameSettings, getAllGameSettings, updateGameSettings, getCrashSettingsForOperator, getRouletteSettingsForOperator, getGameSettingsForOperator, updateOperatorGameSettings } from '../src/services/gameSettings.js';

describe('Game Settings', () => {
  before(async () => {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/betzone_test_gamesettings');
    // Eski test DB'lerinde partial-olmayan `gameId_1` unique index kalıntısı
    // olabilir (schema artık operatorId + iki partial unique index
    // tanımlıyor, bkz. models/GameSettings.js) — production'daki
    // premium/inhouse-provider/engine/scripts/migrations/add-operator-to-game-settings.mjs'nin test
    // ortamındaki eşdeğeri.
    await GameSettings.syncIndexes();
  });

  after(async () => {
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await User.deleteMany({});
    await GameSettings.deleteMany({});
  });

  describe('initDefaultGameSettings', () => {
    it('should create default settings for Crash and Roulette', async () => {
      await initDefaultGameSettings();

      const count = await GameSettings.countDocuments();
      assert.equal(count, 15);

      const crash = await GameSettings.findOne({ gameId: 'inhouse-crash' });
      assert.ok(crash);
      assert.equal(crash.gameTitle, 'Crash');
      assert.equal(crash.crashHouseEdgePercent, 3);
      assert.equal(crash.crashMinBet, 1);
      assert.equal(crash.crashMaxBet, 50000);

      const roulette = await GameSettings.findOne({ gameId: 'inhouse-roulette' });
      assert.ok(roulette);
      assert.equal(roulette.gameTitle, 'European Roulette');
      assert.equal(roulette.rouletteHouseEdgePercent, 2.7);
      assert.equal(roulette.rouletteMinBet, 1);
      assert.equal(roulette.rouletteMaxBet, 50000);
    });

    it('should create default settings for the 5 newly wired games', async () => {
      await initDefaultGameSettings();

      const mines = await GameSettings.findOne({ gameId: 'inhouse-mines' });
      assert.ok(mines);
      assert.equal(mines.gameTitle, 'Mines');
      assert.equal(mines.minesPayoutFactor, 0.97);
      assert.equal(mines.minesMinBet, 1);
      assert.equal(mines.minesMaxBet, 50000);

      const dice = await GameSettings.findOne({ gameId: 'inhouse-dice' });
      assert.ok(dice);
      assert.equal(dice.gameTitle, 'Dice');
      assert.equal(dice.dicePayoutFactor, 97);

      const limbo = await GameSettings.findOne({ gameId: 'inhouse-limbo' });
      assert.ok(limbo);
      assert.equal(limbo.gameTitle, 'Limbo');
      assert.equal(limbo.limboHouseEdgePercent, 3);

      const hilo = await GameSettings.findOne({ gameId: 'inhouse-hilo' });
      assert.ok(hilo);
      assert.equal(hilo.gameTitle, 'Hi-Lo');
      assert.equal(hilo.hiloPayoutFactor, 0.97);

      const dragonTiger = await GameSettings.findOne({ gameId: 'inhouse-dragontiger' });
      assert.ok(dragonTiger);
      assert.equal(dragonTiger.gameTitle, 'Dragon Tiger');
      assert.equal(dragonTiger.dragonTigerWinMultiplier, 2);
      assert.equal(dragonTiger.dragonTigerTieMultiplier, 13);
      assert.equal(dragonTiger.dragonTigerTiePushMultiplier, 0.5);
    });

    it('should create default settings for the 6 Faz-2 games', async () => {
      await initDefaultGameSettings();

      const plinko = await GameSettings.findOne({ gameId: 'inhouse-plinko' });
      assert.ok(plinko);
      assert.equal(plinko.plinkoPayoutScale, 1.0);

      // Wheel 2026-11'de yayından kalktı (provider c6faaa9 — wheelHandler ve
      // wheelPayoutScale tamamen silindi); seed listesindeki 15. SLOT'u Crazy
      // Wheel aldı, bu yüzden bu bloğun sayısında (6) değişiklik YOK. Crazy
      // Wheel MÜHÜRLÜ olduğu için burada yalnız satır varlığı + bet aralığı
      // okunur; operatör yetkisi aşağıdaki 'crazywheel operator settings
      // (sealed math)' describe'ında doğrulanır.
      const crazywheel = await GameSettings.findOne({ gameId: 'inhouse-crazywheel' });
      assert.ok(crazywheel);
      assert.equal(crazywheel.gameTitle, 'Crazy Wheel');
      assert.equal(crazywheel.crazywheelMinBet, 1);
      assert.equal(crazywheel.crazywheelMaxBet, 1000);
      assert.equal(crazywheel.isActive, true);
      // Eski `wheelPayoutScale` knobu artık hiçbir satırda yok.
      assert.equal(crazywheel.wheelPayoutScale, undefined);

      const keno = await GameSettings.findOne({ gameId: 'inhouse-keno' });
      assert.ok(keno);
      assert.equal(keno.kenoPayoutScale, 1.0);

      const baccarat = await GameSettings.findOne({ gameId: 'inhouse-baccarat' });
      assert.ok(baccarat);
      assert.equal(baccarat.baccaratBankerMultiplier, 1.95);
      assert.equal(baccarat.baccaratPlayerMultiplier, 2);
      assert.equal(baccarat.baccaratTieMultiplier, 9);

      const blackjack = await GameSettings.findOne({ gameId: 'inhouse-blackjack' });
      assert.ok(blackjack);
      assert.equal(blackjack.blackjackPayoutMult, 2.5);
      assert.equal(blackjack.blackjackWinMult, 2);
      assert.equal(blackjack.dealerHitsSoft17, true);

      const vp = await GameSettings.findOne({ gameId: 'inhouse-videopoker' });
      assert.ok(vp);
      assert.equal(vp.vpJacksOrBetterMult, 1);
      assert.equal(vp.vpRoyalFlushMult, 800);
    });

    // Coin Flip (14. oyun) — ONAYLI spec 2026-10-09: RTP %98.00 (mult 1.96),
    // min 1.00 / max 1.000,00 TRY. Bu değerler math spec dışına taşamaz.
    it('should create default settings for Coin Flip with approved spec values', async () => {
      await initDefaultGameSettings();

      const coinflip = await GameSettings.findOne({ gameId: 'inhouse-coinflip' });
      assert.ok(coinflip);
      assert.equal(coinflip.gameTitle, 'Coin Flip');
      assert.equal(coinflip.coinflipPayoutMult, 1.96);
      assert.equal(coinflip.coinflipMinBet, 1);
      assert.equal(coinflip.coinflipMaxBet, 1000);
      assert.equal(coinflip.isActive, true);
    });

    it('should not create duplicates on second call', async () => {
      await initDefaultGameSettings();
      const count1 = await GameSettings.countDocuments();
      await initDefaultGameSettings();
      const count2 = await GameSettings.countDocuments();
      assert.equal(count1, count2);
    });

    // Regresyon: crashGame.js ve rouletteGame.js her ikisi de sunucu
    // açılışında ilk turda bu fonksiyonu tetikleyebilir — eşzamanlı
    // çağrılar find+create yarışında tekilliği bozup gameId başına iki
    // kayıt oluşturabiliyordu (unique index sessizce etkisizdi, çünkü
    // şemada aynı alan için hem `unique: true` hem ayrı bir
    // `schema.index()` tanımlıydı — Mongoose ikisini çakışan indeks
    // olarak görüp index'i düzgün kurmuyordu).
    it('should not create duplicates when called concurrently', async () => {
      await Promise.all([
        initDefaultGameSettings(),
        initDefaultGameSettings(),
        initDefaultGameSettings(),
      ]);
      const crashCount = await GameSettings.countDocuments({ gameId: 'inhouse-crash' });
      const rouletteCount = await GameSettings.countDocuments({ gameId: 'inhouse-roulette' });
      assert.equal(crashCount, 1);
      assert.equal(rouletteCount, 1);
    });
  });

  describe('getGameSettings', () => {
    it('should return game settings by gameId', async () => {
      await initDefaultGameSettings();
      
      const crash = await getGameSettings('inhouse-crash');
      assert.ok(crash);
      assert.equal(crash.gameId, 'inhouse-crash');
      
      const roulette = await getGameSettings('inhouse-roulette');
      assert.ok(roulette);
      assert.equal(roulette.gameId, 'inhouse-roulette');
    });

    it('should return null for non-existent game', async () => {
      const settings = await getGameSettings('non-existent');
      assert.equal(settings, null);
    });
  });

  describe('getAllGameSettings', () => {
    it('should return all game settings sorted by gameId', async () => {
      await initDefaultGameSettings();
      
      const settings = await getAllGameSettings();
      assert.equal(settings.length, 15);
      assert.deepEqual(settings.map(s => s.gameId), [
        'inhouse-baccarat', 'inhouse-blackjack', 'inhouse-coinflip', 'inhouse-crash', 'inhouse-crazywheel',
        'inhouse-dice', 'inhouse-dragontiger', 'inhouse-hilo', 'inhouse-keno', 'inhouse-kingofmoney',
        'inhouse-limbo', 'inhouse-mines', 'inhouse-plinko', 'inhouse-roulette', 'inhouse-videopoker',
      ]);
    });
  });

  describe('getCrashSettingsForOperator', () => {
    it('should lazy-seed and return operator-scoped crash settings', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      const crash = await getCrashSettingsForOperator(operatorId);
      assert.ok(crash);
      assert.equal(crash.gameId, 'inhouse-crash');
      assert.equal(String(crash.operatorId), String(operatorId));
    });

    it('should isolate settings between two operators', async () => {
      const mongoose = (await import('mongoose')).default;
      const opA = new mongoose.Types.ObjectId();
      const opB = new mongoose.Types.ObjectId();

      const crashA = await getCrashSettingsForOperator(opA);
      crashA.crashHouseEdgePercent = 4;
      await crashA.save();

      const crashB = await getCrashSettingsForOperator(opB);
      assert.equal(crashB.crashHouseEdgePercent, 3); // varsayılan, opA'nın değişikliğinden etkilenmemeli
    });
  });

  describe('getRouletteSettingsForOperator', () => {
    it('should lazy-seed and return operator-scoped roulette settings', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      const roulette = await getRouletteSettingsForOperator(operatorId);
      assert.ok(roulette);
      assert.equal(roulette.gameId, 'inhouse-roulette');
      assert.equal(String(roulette.operatorId), String(operatorId));
    });
  });

  describe('updateGameSettings', () => {
    it('should update crash settings with change log', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      const result = await updateGameSettings('inhouse-crash', {
        crashHouseEdgePercent: 15,
        crashMinBet: 2,
        crashMaxBet: 25000,
      }, admin._id, { reason: 'House edge reduced for promotion' });
      
      assert.ok(result.settings);
      assert.equal(result.settings.crashHouseEdgePercent, 15);
      assert.equal(result.settings.crashMinBet, 2);
      assert.equal(result.settings.crashMaxBet, 25000);
      assert.equal(result.settings.updatedBy.toString(), admin._id.toString());
      assert.equal(result.changes.length, 3);
      assert.equal(result.changes[0].field, 'crashHouseEdgePercent');
      assert.equal(result.changes[0].oldValue, 3);
      assert.equal(result.changes[0].newValue, 15);
      assert.equal(result.changes[0].reason, 'House edge reduced for promotion');
    });

    it('should update roulette settings with change log', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      const result = await updateGameSettings('inhouse-roulette', {
        rouletteHouseEdgePercent: 3.5,
        rouletteMinBet: 2,
        rouletteMaxBet: 25000,
        rouletteMaxPayout: 35,
      }, admin._id, { reason: 'Adjusted for high rollers' });
      
      assert.equal(result.settings.rouletteHouseEdgePercent, 3.5);
      assert.equal(result.settings.rouletteMinBet, 2);
      assert.equal(result.settings.rouletteMaxBet, 25000);
      assert.equal(result.settings.rouletteMaxPayout, 35);
      assert.equal(result.changes.length, 4);
    });

    it('should update mines settings with change log', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      const result = await updateGameSettings('inhouse-mines', {
        minesPayoutFactor: 0.9,
        minesMinBet: 5,
        minesMaxBet: 10000,
      }, admin._id, { reason: 'RTP artışı' });

      assert.equal(result.settings.minesPayoutFactor, 0.9);
      assert.equal(result.settings.minesMinBet, 5);
      assert.equal(result.settings.minesMaxBet, 10000);
      assert.equal(result.changes.length, 3);
    });

    it('should update baccarat multipliers with change log', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      // NOT: varsayılanlar artık zaten standart bakara oranları (1.95/2.0/9,
      // bkz. initDefaultGameSettings) — changeLog mekanizmasını gerçekten
      // test edebilmek için varsayılandan FARKLI değerlere güncelliyoruz.
      const result = await updateGameSettings('inhouse-baccarat', {
        baccaratBankerMultiplier: 1.8,
        baccaratPlayerMultiplier: 1.85,
        baccaratTieMultiplier: 10,
      }, admin._id, { reason: 'Yüksek bahis segmenti için özel oran' });

      assert.equal(result.settings.baccaratBankerMultiplier, 1.8);
      assert.equal(result.settings.baccaratPlayerMultiplier, 1.85);
      assert.equal(result.settings.baccaratTieMultiplier, 10);
      assert.equal(result.changes.length, 3);
    });

    it('should toggle blackjack dealerHitsSoft17 and payout multipliers', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      // NOT: varsayılanlar artık zaten standart 3:2 ödeme + 2x normal kazanç
      // (bkz. initDefaultGameSettings) — changeLog mekanizmasını gerçekten
      // test edebilmek için payout/win değerlerini varsayılandan FARKLI
      // (ama şema aralığı içinde) seçiyoruz.
      const result = await updateGameSettings('inhouse-blackjack', {
        dealerHitsSoft17: false,
        blackjackPayoutMult: 2.2,
        blackjackWinMult: 1.8,
      }, admin._id, { reason: 'Dealer hits soft 17 kuralına dönüş + özel ödeme' });

      assert.equal(result.settings.dealerHitsSoft17, false);
      assert.equal(result.settings.blackjackPayoutMult, 2.2);
      assert.equal(result.settings.blackjackWinMult, 1.8);
      assert.equal(result.changes.length, 3);
    });

    it('should reject plinko max bet below min bet', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      try {
        await updateGameSettings('inhouse-plinko', {
          plinkoMinBet: 100,
          plinkoMaxBet: 10,
        }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Max bet min betten büyük olmalı'));
      }
    });

    it('should reject dragon tiger max bet below min bet', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      try {
        await updateGameSettings('inhouse-dragontiger', {
          dragonTigerMinBet: 100,
          dragonTigerMaxBet: 10,
        }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Max bet min betten büyük olmalı'));
      }
    });

    it('should validate crash house edge range', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      try {
        await updateGameSettings('inhouse-crash', { crashHouseEdgePercent: 60 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.equal(err.code, 'INVALID_RANGE');
        assert.ok(err.message.includes('2-50'));
      }
    });

    it('should validate roulette house edge range', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      try {
        await updateGameSettings('inhouse-roulette', { rouletteHouseEdgePercent: 15 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.equal(err.code, 'INVALID_RANGE');
        assert.ok(err.message.includes('1.1-10'));
      }
    });

    it('should validate min bet positive', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      try {
        await updateGameSettings('inhouse-crash', { crashMinBet: 0 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('pozitif'));
      }
    });

    it('should validate max bet > min bet', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      try {
        await updateGameSettings('inhouse-crash', { crashMaxBet: 0.5, crashMinBet: 1 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('büyük'));
      }
    });

    it('should throw error for non-existent game', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      try {
        await updateGameSettings('non-existent', { crashHouseEdgePercent: 10 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('bulunamadı'));
      }
    });

    it('should throw error for no valid fields', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      try {
        await updateGameSettings('inhouse-crash', { invalidField: 'test' }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('geçerli alan yok'));
      }
    });

    it('should accumulate change log over multiple updates', async () => {
      await initDefaultGameSettings();
      
      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });
      
      await updateGameSettings('inhouse-crash', { crashHouseEdgePercent: 15 }, admin._id, { reason: 'First change' });
      await updateGameSettings('inhouse-crash', { crashMinBet: 2 }, admin._id, { reason: 'Second change' });
      
      const settings = await GameSettings.findOne({ gameId: 'inhouse-crash' });
      assert.equal(settings.changeLog.length, 2);
      assert.equal(settings.changeLog[0].field, 'crashHouseEdgePercent');
      assert.equal(settings.changeLog[1].field, 'crashMinBet');
    });

    it('should update coinflip settings with change log', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      const result = await updateGameSettings('inhouse-coinflip', {
        coinflipPayoutMult: 1.95,
        coinflipMinBet: 2,
        coinflipMaxBet: 2000,
      }, admin._id, { reason: 'Operator request' });

      assert.equal(result.settings.coinflipPayoutMult, 1.95);
      assert.equal(result.settings.coinflipMinBet, 2);
      assert.equal(result.settings.coinflipMaxBet, 2000);
      assert.equal(result.changes.length, 3);
      assert.equal(result.changes[0].field, 'coinflipPayoutMult');
    });

    // mult > 1.96 = şema tavanı (RTP %98.00; RTP tavanı %99 = 1.98'in altında). Tavanın
    // üstü RTP_EXCEEDS_CAP, tabanın altı INVALID_RANGE.
    it('should validate coinflip payout multiplier range', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      try {
        await updateGameSettings('inhouse-coinflip', { coinflipPayoutMult: 2.01 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.equal(err.code, 'RTP_EXCEEDS_CAP');
        assert.ok(err.message.includes('1.8-1.96'));
      }

      // Tavan-düzeltmesi regresyonu (Burak onayı 2026-10-22, madde 7): 1.98 eski
      // tavanın (2.0) altında ama yeni tavanın (1.96) ÜSTÜNDE — asıl yeni reddedilen
      // vak'a bu; 2.01 hem eskide hem yenide reddedilirdi.
      try {
        await updateGameSettings('inhouse-coinflip', { coinflipPayoutMult: 1.98 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.equal(err.code, 'RTP_EXCEEDS_CAP');
        assert.ok(err.message.includes('1.8-1.96'));
      }

      try {
        await updateGameSettings('inhouse-coinflip', { coinflipPayoutMult: 1.79 }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.equal(err.code, 'INVALID_RANGE');
        assert.ok(err.message.includes('1.8-1.96'));
      }
    });

    it('should reject coinflip max bet below min bet', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      try {
        await updateGameSettings('inhouse-coinflip', {
          coinflipMinBet: 100,
          coinflipMaxBet: 10,
        }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Max bet min betten büyük olmalı'));
      }
    });
  });

  // Coin Flip operatör yolu — engine (instantGameEngine.js) her istekte
  // getGameSettingsForOperator + GAME_FIELD_META üzerinden bu akışı kullanır.
  describe('coinflip operator settings', () => {
    it('should lazy-seed operator-scoped coinflip settings with approved defaults', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      const settings = await getGameSettingsForOperator(operatorId, 'inhouse-coinflip');
      assert.ok(settings);
      assert.equal(settings.gameId, 'inhouse-coinflip');
      assert.equal(String(settings.operatorId), String(operatorId));
      assert.equal(settings.coinflipPayoutMult, 1.96);
      assert.equal(settings.coinflipMinBet, 1);
      assert.equal(settings.coinflipMaxBet, 1000);
    });

    it('should update operator coinflip settings via updateOperatorGameSettings', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      const { settings, changes } = await updateOperatorGameSettings(operatorId, 'inhouse-coinflip', {
        coinflipPayoutMult: 1.9,
        coinflipMaxBet: 500,
      }, { reason: 'Season tuning' });

      assert.equal(settings.coinflipPayoutMult, 1.9);
      assert.equal(settings.coinflipMaxBet, 500);
      assert.equal(settings.coinflipMinBet, 1); // dokunulmadı
      assert.equal(changes.length, 2);
    });

    it('should reject operator coinflip multiplier outside the safety range', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      try {
        await updateOperatorGameSettings(operatorId, 'inhouse-coinflip', { coinflipPayoutMult: 1.98 });
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.equal(err.code, 'RTP_EXCEEDS_CAP');
        assert.ok(err.message.includes('1.8-1.96'));
      }
    });

    it('should reject operator coinflip max below min', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      try {
        await updateOperatorGameSettings(operatorId, 'inhouse-coinflip', {
          coinflipMinBet: 500,
          coinflipMaxBet: 100,
        });
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Max bet min betten büyük olmalı'));
      }
    });

    it('should reject unknown fields for operator coinflip update', async () => {
      const mongoose = (await import('mongoose')).default;
      const operatorId = new mongoose.Types.ObjectId();

      try {
        await updateOperatorGameSettings(operatorId, 'inhouse-coinflip', { minesPayoutFactor: 0.9 });
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('geçerli alan yok'));
      }
    });
  });

  // King of Money — mühürlü matematik: operatör yalnız bet aralığı + aç/kapat yazar.
  describe('kingofmoney operator settings (sealed math)', () => {
    it('should lazy-seed operator-scoped kingofmoney settings with the 0.20–100 band', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      const settings = await getGameSettingsForOperator(operatorId, 'inhouse-kingofmoney');
      assert.equal(settings.gameId, 'inhouse-kingofmoney');
      assert.equal(settings.gameTitle, 'King of Money');
      assert.equal(settings.kingofmoneyMinBet, 0.2);
      assert.equal(settings.kingofmoneyMaxBet, 100);
      assert.equal(settings.isActive, true);
    });

    it('should accept a bet band and reject max below min', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      const { settings } = await updateOperatorGameSettings(operatorId, 'inhouse-kingofmoney', { kingofmoneyMinBet: 0.5, kingofmoneyMaxBet: 50 });
      assert.equal(settings.kingofmoneyMinBet, 0.5);
      assert.equal(settings.kingofmoneyMaxBet, 50);
      await assert.rejects(
        updateOperatorGameSettings(operatorId, 'inhouse-kingofmoney', { kingofmoneyMinBet: 10, kingofmoneyMaxBet: 5 }),
        (err) => err.code === 'INVALID_RANGE' || /min/i.test(err.message),
      );
    });

    it('should refuse any payout knob (no RTP field is writable)', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      await assert.rejects(
        updateOperatorGameSettings(operatorId, 'inhouse-kingofmoney', { coinflipPayoutMult: 1.9, kingofmoneyPayoutMult: 2 }),
        (err) => err.message.includes('geçerli alan yok'),
      );
    });
  });

  // Crazy Wheel — Wheel'in yerine geçti (ONAYLI spec 2026-11-02): mühürlü
  // matematik (provider math/crazyWheelMath.js — paytable/sabitleri), operatör
  // yalnız bet aralığı 1–1000 + aç/kapat yazar. RTP/payout knobu TANIMSIZ.
  describe('crazywheel operator settings (sealed math)', () => {
    it('should lazy-seed operator-scoped crazywheel settings with the 1–1000 band', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      const settings = await getGameSettingsForOperator(operatorId, 'inhouse-crazywheel');
      assert.equal(settings.gameId, 'inhouse-crazywheel');
      assert.equal(settings.gameTitle, 'Crazy Wheel');
      assert.equal(settings.crazywheelMinBet, 1);
      assert.equal(settings.crazywheelMaxBet, 1000);
      assert.equal(settings.isActive, true);
    });

    it('should accept a bet band and reject max below min', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      const { settings } = await updateOperatorGameSettings(operatorId, 'inhouse-crazywheel', { crazywheelMinBet: 5, crazywheelMaxBet: 500 });
      assert.equal(settings.crazywheelMinBet, 5);
      assert.equal(settings.crazywheelMaxBet, 500);
      // 400 INVALID_RANGE — şemanın ifade edemediği tek çapraz kısıt (max >= min).
      await assert.rejects(
        updateOperatorGameSettings(operatorId, 'inhouse-crazywheel', { crazywheelMinBet: 100, crazywheelMaxBet: 10 }),
        (err) => err.code === 'INVALID_RANGE' && err.status === 400,
      );
    });

    it('should reject crazywheel max bet below min bet', async () => {
      await initDefaultGameSettings();

      const admin = await User.create({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        role: 'admin',
      });

      try {
        await updateGameSettings('inhouse-crazywheel', {
          crazywheelMinBet: 100,
          crazywheelMaxBet: 10,
        }, admin._id);
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Max bet min betten büyük olmalı'));
      }
    });

    // Cross-game bleed: OPERATOR_ALLOWED_FIELDS['inhouse-crazywheel'] üç anahtar
    // (min/max/isActive) — başka bir oyunun alanı bu update'e GİREMEZ.
    it('should reject another game\'s field on crazywheel update (cross-game bleed)', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      await assert.rejects(
        updateOperatorGameSettings(operatorId, 'inhouse-crazywheel', { plinkoPayoutScale: 1.0 }),
        (err) => err.message.includes('geçerli alan yok'),
      );
      // Eski Wheel satırının knobu da dahil: hiçbir payout/house-edge alanı geçmez.
      await assert.rejects(
        updateOperatorGameSettings(operatorId, 'inhouse-crazywheel', { wheelPayoutScale: 1.2 }),
        (err) => err.message.includes('geçerli alan yok'),
      );
    });

    // MÜHÜR: crazywheel için yazılabilir hiçbir RTP/payout knobu YOK — ne kendi
    // adıyla (crazywheelPayoutScale/crazywheelHouseEdgePercent/crazywheelMult),
    // ne başka bir oyunun knobu, ne de serbest alan. Şema + OPERATOR_ALLOWED_FIELDS
    // birlikte düşerse bu test kırılır.
    it('should refuse any payout knob (no RTP field is writable)', async () => {
      const operatorId = new mongoose.Types.ObjectId();
      await assert.rejects(
        updateOperatorGameSettings(operatorId, 'inhouse-crazywheel', {
          crazywheelPayoutScale: 1.2,
          crazywheelHouseEdgePercent: 5,
          crazywheelMult: 25,
          coinflipPayoutMult: 1.9,
          kingofmoneyPayoutMult: 2,
        }),
        (err) => err.message.includes('geçerli alan yok'),
      );
      // Reddedilen update hiçbir iz bırakmamalı: bant hâlâ varsayılan 1–1000.
      const settings = await getGameSettingsForOperator(operatorId, 'inhouse-crazywheel');
      assert.equal(settings.crazywheelMinBet, 1);
      assert.equal(settings.crazywheelMaxBet, 1000);
    });
  });
});