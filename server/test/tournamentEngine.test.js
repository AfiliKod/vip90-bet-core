import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePool, perEntryContribution, validatePercents, rankEntries, distributePrizes,
  maskName, phaseOf, DEFAULT_PRIZE_PERCENTS,
} from '../src/services/tournaments/engine.js';

const sum = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe('tournament pool', () => {
  it('grows by fee share plus boost per entry on top of the guarantee', () => {
    const t = { guaranteedPool: 1000, entryFee: 50, poolContributionPct: 80, poolPerEntry: 5 };
    assert.equal(perEntryContribution(t), 45);
    assert.equal(computePool(t, 0), 1000);
    assert.equal(computePool(t, 10), 1450);
  });

  it('free tournaments grow by the boost alone', () => {
    assert.equal(computePool({ guaranteedPool: 500, entryFee: 0, poolPerEntry: 10 }, 7), 570);
  });

  it('is capped by maxPool, never below the guarantee', () => {
    const t = { guaranteedPool: 1000, entryFee: 100, poolContributionPct: 100, maxPool: 1500 };
    assert.equal(computePool(t, 100), 1500);
    assert.equal(computePool({ ...t, maxPool: 200 }, 100), 1000);
  });
});

describe('prize table validation', () => {
  it('accepts the default table and rejects bad ones', () => {
    assert.equal(validatePercents([...DEFAULT_PRIZE_PERCENTS]), true);
    assert.equal(validatePercents([50, 40]), false);
    assert.equal(validatePercents([]), false);
    assert.equal(validatePercents([100, 0]), false);
    assert.equal(validatePercents([60, 40.004]), true);
  });
});

describe('ranking', () => {
  it('orders by score, shares ranks on ties and leaves zero scores unranked', () => {
    const r = rankEntries([
      { id: 'a', score: 10 }, { id: 'b', score: 30 }, { id: 'c', score: 10 }, { id: 'd', score: 0 }, { id: 'e', score: 5 },
    ]);
    assert.deepEqual(r.map((e) => [e.id, e.rank]), [['b', 1], ['a', 2], ['c', 2], ['e', 4], ['d', null]]);
  });

  it('breaks the display order of equal scores by earlier join', () => {
    const r = rankEntries([
      { id: 'late', score: 5, joinedAt: '2026-12-05T10:00:00Z' },
      { id: 'early', score: 5, joinedAt: '2026-12-05T09:00:00Z' },
    ]);
    assert.deepEqual(r.map((e) => e.id), ['early', 'late']);
    assert.equal(r[0].rank, r[1].rank);
  });
});

describe('prize distribution', () => {
  it('pays the table and the whole pool', () => {
    const ranked = rankEntries([1, 2, 3].map((i) => ({ id: i, score: 100 - i })));
    const out = distributePrizes(1000, [50, 30, 20], ranked);
    assert.deepEqual(out.map((e) => e.prize), [500, 300, 200]);
  });

  it('tied players split the ranks they cover', () => {
    const ranked = rankEntries([{ id: 'a', score: 9 }, { id: 'b', score: 5 }, { id: 'c', score: 5 }, { id: 'd', score: 1 }]);
    const out = distributePrizes(1000, [50, 30, 20], ranked);
    const byId = Object.fromEntries(out.map((e) => [e.id, e.prize]));
    assert.equal(byId.a, 500);
    assert.equal(byId.b, 250);
    assert.equal(byId.c, 250);
    assert.equal(byId.d, 0);
  });

  it('a tie across the last paid rank shares that rank among all tied players', () => {
    const ranked = rankEntries([{ id: 'a', score: 9 }, { id: 'b', score: 5 }, { id: 'c', score: 5 }]);
    const out = distributePrizes(900, [60, 40], ranked);
    const byId = Object.fromEntries(out.map((e) => [e.id, e.prize]));
    assert.equal(byId.a, 540);
    assert.equal(byId.b, 180);
    assert.equal(byId.c, 180);
    assert.equal(sum(out.map((e) => e.prize)), 900);
  });

  it('redistributes unused ranks when fewer players place', () => {
    const ranked = rankEntries([{ id: 'a', score: 9 }, { id: 'b', score: 4 }, { id: 'z', score: 0 }]);
    const out = distributePrizes(1000, [...DEFAULT_PRIZE_PERCENTS], ranked);
    const byId = Object.fromEntries(out.map((e) => [e.id, e.prize]));
    assert.equal(byId.a, 600);
    assert.equal(byId.b, 400);
    assert.equal(byId.z, 0);
  });

  it('gives the rounding remainder to the first rank', () => {
    const ranked = rankEntries([1, 2, 3].map((i) => ({ id: i, score: 10 - i })));
    const out = distributePrizes(100, [33.34, 33.33, 33.33], ranked);
    assert.equal(sum(out.map((e) => e.prize)), 100);
    assert.ok(out[0].prize >= out[1].prize);
  });

  it('pays nothing without placed players or pool', () => {
    assert.deepEqual(distributePrizes(1000, [100], rankEntries([{ score: 0 }])).map((e) => e.prize), [0]);
    assert.deepEqual(distributePrizes(0, [100], rankEntries([{ score: 3 }])).map((e) => e.prize), [0]);
  });
});

describe('helpers', () => {
  it('masks names', () => {
    assert.equal(maskName('shadow_wolf1234'), 'sh***34');
    assert.equal(maskName('abc'), 'a***');
  });

  it('derives the phase from status and window', () => {
    const t = { status: 'published', startsAt: '2026-12-05T10:00:00Z', endsAt: '2026-12-05T12:00:00Z' };
    assert.equal(phaseOf(t, new Date('2026-12-05T09:59:59Z')), 'upcoming');
    assert.equal(phaseOf(t, new Date('2026-12-05T10:00:00Z')), 'running');
    assert.equal(phaseOf(t, new Date('2026-12-05T12:00:00Z')), 'finished');
    assert.equal(phaseOf({ ...t, status: 'settled' }), 'settled');
  });
});
