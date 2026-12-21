/**
 * The < 99 % RTP cap on game settings writes (services/gameSettings.js): the platform (admin)
 * path `updateGameSettings` and the per-operator path `updateOperatorGameSettings`. The cap is
 * platform-wide: every operator gets the same refusal, and a refusal leaves every operator's
 * settings untouched.
 *
 * Field bounds (models/GameSettings.js) apply in every installation; the analytic check on the
 * merged settings needs the in-house provider's math/rtpCaps.js and is skipped without it.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import GameSettings from '../src/models/GameSettings.js';
import {
  RTP_CAP_ERROR_CODE,
  analyticRtpCapAvailable,
  gameSettingBounds,
  initDefaultGameSettings,
  updateGameSettings,
  updateOperatorGameSettings,
  getGameSettingsForOperator,
} from '../src/services/gameSettings.js';

const provider = analyticRtpCapAvailable()
  ? await import('../src/premium/inhouse-provider/math/rtpCaps.js')
  : null;
const skipWithoutProvider = provider ? false : 'in-house provider not installed';

// Each patch would let the RTP reach 99 % (or 100 %): refused on both paths.
const OVER_CAP = [
  ['inhouse-crash', { crashHouseEdgePercent: 1 }],
  ['inhouse-crash', { crashHouseEdgePercent: 0 }],
  ['inhouse-limbo', { limboHouseEdgePercent: 1 }],
  ['inhouse-roulette', { rouletteHouseEdgePercent: 1 }],
  ['inhouse-roulette', { rouletteHouseEdgePercent: 0 }],
  ['inhouse-mines', { minesPayoutFactor: 0.99 }],
  ['inhouse-dice', { dicePayoutFactor: 99 }],
  ['inhouse-hilo', { hiloPayoutFactor: 0.99 }],
  ['inhouse-plinko', { plinkoPayoutScale: 1.03 }],
  ['inhouse-plinko', { plinkoPayoutScale: 1.3 }],
  ['inhouse-keno', { kenoPayoutScale: 1.03 }],
  ['inhouse-coinflip', { coinflipPayoutMult: 1.98 }],
  ['inhouse-coinflip', { coinflipPayoutMult: 2.0 }],
  ['inhouse-dragontiger', { dragonTigerTiePushMultiplier: 0.83 }],
  ['inhouse-dragontiger', { dragonTigerTiePushMultiplier: 1.0 }],
  ['inhouse-baccarat', { baccaratBankerMultiplier: 1.96 }],
  ['inhouse-baccarat', { baccaratBankerMultiplier: 2.0 }],
  ['inhouse-baccarat', { baccaratTieMultiplier: 10.5 }],
  ['inhouse-blackjack', { blackjackWinMult: 2.05 }],
  ['inhouse-videopoker', { vpJacksOrBetterMult: 1.05 }],
];

// At the edge of the allowed ranges, still strictly below 99 %.
const AT_EDGE = [
  ['inhouse-crash', { crashHouseEdgePercent: 2 }],
  ['inhouse-roulette', { rouletteHouseEdgePercent: 1.1 }],
  ['inhouse-mines', { minesPayoutFactor: 0.989 }],
  ['inhouse-dice', { dicePayoutFactor: 98.9 }],
  ['inhouse-plinko', { plinkoPayoutScale: 1.02 }],
  ['inhouse-keno', { kenoPayoutScale: 1.02 }],
  ['inhouse-coinflip', { coinflipPayoutMult: 1.96 }],
  ['inhouse-dragontiger', { dragonTigerWinMultiplier: 2, dragonTigerTiePushMultiplier: 0.82 }],
  ['inhouse-baccarat', { baccaratBankerMultiplier: 1.95, baccaratTieMultiplier: 10.4 }],
  ['inhouse-blackjack', { blackjackPayoutMult: 2.5, blackjackWinMult: 2, dealerHitsSoft17: false }],
  ['inhouse-videopoker', {
    vpRoyalFlushMult: 800, vpStraightFlushMult: 50, vpFourKindMult: 25, vpFullHouseMult: 9, vpFlushMult: 6,
    vpStraightMult: 4, vpThreeKindMult: 3, vpTwoPairMult: 2, vpJacksOrBetterMult: 1,
  }],
];

const isCapRefusal = (err) => err.code === RTP_CAP_ERROR_CODE && err.status === 400;
const strip = (doc) => {
  const { updatedAt, changeLog, createdAt, __v, ...rest } = doc;
  return rest;
};
const snapshot = async () => (await GameSettings.find({}).sort({ operatorId: 1, gameId: 1 }).lean()).map(strip);

describe('RTP cap on game settings writes (< 99 %)', () => {
  const adminId = new mongoose.Types.ObjectId();
  const operatorA = new mongoose.Types.ObjectId();
  const operatorB = new mongoose.Types.ObjectId();

  before(async () => {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/betzone_test_rtpcapwrites');
    await GameSettings.syncIndexes();
  });

  after(async () => {
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await GameSettings.deleteMany({});
    await initDefaultGameSettings();
  });

  it('refuses RTP >= 99 % on the admin path and on every operator with RTP_EXCEEDS_CAP', async () => {
    for (const [gameId, patch] of OVER_CAP) {
      const what = `${gameId} ${JSON.stringify(patch)}`;
      await assert.rejects(() => updateGameSettings(gameId, patch, adminId), isCapRefusal, `admin: ${what}`);
      await assert.rejects(() => updateOperatorGameSettings(operatorA, gameId, patch), isCapRefusal, `operator A: ${what}`);
      await assert.rejects(() => updateOperatorGameSettings(operatorB, gameId, patch), isCapRefusal, `operator B: ${what}`);
    }
  });

  it('accepts settings at the edge of the ranges on both paths', async () => {
    for (const [gameId, patch] of AT_EDGE) {
      const a = await updateGameSettings(gameId, patch, adminId);
      for (const [k, v] of Object.entries(patch)) assert.equal(a.settings[k], v, `admin ${gameId}.${k}`);
      const o = await updateOperatorGameSettings(operatorA, gameId, patch);
      for (const [k, v] of Object.entries(patch)) assert.equal(o.settings[k], v, `operator ${gameId}.${k}`);
    }
  });

  it('the non-RTP side of a range answers INVALID_RANGE', async () => {
    const cases = [
      ['inhouse-crash', { crashHouseEdgePercent: 60 }],
      ['inhouse-dice', { dicePayoutFactor: 40 }],
      ['inhouse-plinko', { plinkoPayoutScale: 0.4 }],
      ['inhouse-roulette', { rouletteMaxPayout: 0 }],
      ['inhouse-crash', { crashTickMs: 10 }],
      ['inhouse-dice', { dicePayoutFactor: 'abc' }],
    ];
    for (const [gameId, patch] of cases) {
      const invalid = (err) => err.code === 'INVALID_RANGE' && err.status === 400;
      await assert.rejects(() => updateGameSettings(gameId, patch, adminId), invalid, `admin ${JSON.stringify(patch)}`);
      await assert.rejects(() => updateOperatorGameSettings(operatorA, gameId, patch), invalid, `operator ${JSON.stringify(patch)}`);
    }
  });

  it('a refused write changes no settings document of any operator', async () => {
    await updateOperatorGameSettings(operatorA, 'inhouse-dice', { dicePayoutFactor: 96 });
    await updateOperatorGameSettings(operatorB, 'inhouse-dice', { dicePayoutFactor: 95 });
    const before = await snapshot();

    await assert.rejects(() => updateOperatorGameSettings(operatorA, 'inhouse-dice', { dicePayoutFactor: 99 }), isCapRefusal);
    await assert.rejects(() => updateGameSettings('inhouse-dice', { dicePayoutFactor: 99.5 }, adminId), isCapRefusal);

    assert.deepEqual(await snapshot(), before);
  });

  it('an accepted write of one operator leaves the other operator and the platform settings alone', async () => {
    const platformBefore = (await GameSettings.findOne({ gameId: 'inhouse-plinko', operatorId: null }).lean()).plinkoPayoutScale;
    const b = await getGameSettingsForOperator(operatorB, 'inhouse-plinko');
    const bBefore = b.plinkoPayoutScale;

    await updateOperatorGameSettings(operatorA, 'inhouse-plinko', { plinkoPayoutScale: 1.02 });

    assert.equal((await getGameSettingsForOperator(operatorA, 'inhouse-plinko')).plinkoPayoutScale, 1.02);
    assert.equal((await getGameSettingsForOperator(operatorB, 'inhouse-plinko')).plinkoPayoutScale, bBefore);
    assert.equal((await GameSettings.findOne({ gameId: 'inhouse-plinko', operatorId: null }).lean()).plinkoPayoutScale, platformBefore);
  });

  it('every default setting stays below the cap', async () => {
    for (const doc of await GameSettings.find({}).lean()) {
      for (const [field, value] of Object.entries(doc)) {
        const bounds = gameSettingBounds(field);
        if (!bounds || typeof value !== 'number') continue;
        assert.ok(bounds.lo === undefined || value >= bounds.lo, `${doc.gameId}.${field} = ${value} < ${bounds.lo}`);
        assert.ok(bounds.hi === undefined || value <= bounds.hi, `${doc.gameId}.${field} = ${value} > ${bounds.hi}`);
      }
      if (provider) {
        const bound = provider.maxAnalyticRtp(doc.gameId, doc);
        if (bound) assert.ok(bound.rtp < provider.MAX_RTP, `${doc.gameId} default RTP ${bound.rtp}`);
      }
    }
  });

  describe('with the in-house provider (analytic RTP)', { skip: skipWithoutProvider }, () => {
    it('uses the provider\'s error code', () => {
      assert.equal(RTP_CAP_ERROR_CODE, provider.RTP_CAP_ERROR_CODE);
    });

    it('CORE\'s field bounds stay inside the provider\'s ranges', () => {
      for (const [field, [lo, hi]] of Object.entries(provider.SETTINGS_RANGES)) {
        const bounds = gameSettingBounds(field);
        if (!bounds) continue; // a channel-only knob without a CORE field (wheelPayoutScale)
        assert.ok(bounds.lo >= lo, `${field}: CORE min ${bounds.lo} < provider ${lo}`);
        assert.ok(bounds.hi <= hi, `${field}: CORE max ${bounds.hi} > provider ${hi}`);
      }
    });

    it('checks the merged settings: a stored pre-cap value refuses a write that completes it to >= 99 %', async () => {
      // A tie push stored before the cap (1.0) is not part of the write, which is within its own field
      // bounds; together they make Dragon/Tiger pay 100 %.
      await GameSettings.updateOne({ gameId: 'inhouse-dragontiger', operatorId: null }, { $set: { dragonTigerTiePushMultiplier: 1, dragonTigerWinMultiplier: 1.6 } });
      await assert.rejects(
        () => updateGameSettings('inhouse-dragontiger', { dragonTigerWinMultiplier: 2 }, adminId),
        (err) => isCapRefusal(err) && /dragon\/tiger/.test(err.message),
      );
      const operatorDoc = await getGameSettingsForOperator(operatorA, 'inhouse-dragontiger');
      await GameSettings.updateOne({ _id: operatorDoc._id }, { $set: { dragonTigerTiePushMultiplier: 1, dragonTigerWinMultiplier: 1.6 } });
      await assert.rejects(
        () => updateOperatorGameSettings(operatorA, 'inhouse-dragontiger', { dragonTigerWinMultiplier: 2 }),
        isCapRefusal,
      );
      // Bringing the stored value down below the cap in the same write is accepted.
      const ok = await updateOperatorGameSettings(operatorA, 'inhouse-dragontiger', { dragonTigerWinMultiplier: 2, dragonTigerTiePushMultiplier: 0.8 });
      assert.equal(ok.settings.dragonTigerTiePushMultiplier, 0.8);
    });
  });
});
