import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildListFilter } from '../src/controllers/events.js';

const NOW = Date.parse('2026-12-05T18:00:00Z');

test('hasOdds=1 keeps only events with at least one market', () => {
  assert.deepEqual(buildListFilter({ status: 'upcoming', hasOdds: '1' }, NOW)['markets.0'], { $exists: true });
  assert.deepEqual(buildListFilter({ status: 'upcoming', hasOdds: 'true' }, NOW)['markets.0'], { $exists: true });
});

test('without hasOdds events without markets are still listed', () => {
  assert.ok(!('markets.0' in buildListFilter({ status: 'upcoming' }, NOW)));
  assert.ok(!('markets.0' in buildListFilter({ status: 'upcoming', hasOdds: '0' }, NOW)));
});

test('upcoming keeps the future window and drops archived events', () => {
  const f = buildListFilter({ status: 'upcoming', hasOdds: '1' }, NOW);
  assert.equal(f.status, 'upcoming');
  assert.equal(f.archivedAt, null);
  assert.ok(f.startTime.$lte > new Date(NOW));
});

test('full=1 (admin) has no future window', () => {
  assert.ok(!buildListFilter({ status: 'upcoming', full: '1' }, NOW).startTime);
});

test('search without status combines with the live/upcoming window', () => {
  const f = buildListFilter({ search: 'Real' }, NOW);
  assert.equal(f.$and.length, 2);
  assert.ok(!f.$or);
});
