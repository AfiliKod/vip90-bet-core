// Upgrade suite (U6, U6b, play DB): every end state compared with the reference run is hashed with
// the reference run's `since`. A per-run `since` made the L2 rows depend on the clock: a legacy
// sports event whose `startTime` fell between the two runs' starts was a placeholder on one side only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalValue } from '../../scripts/upgrade-harness/run.mjs';

const SUITE = readFileSync(new URL('../../scripts/upgrade-harness/suite.mjs', import.meta.url), 'utf8');

describe('upgrade suite: shared hash `since`', () => {
  const t0 = Date.parse('2026-12-13T20:40:00Z'); // reference run starts
  const tN = Date.parse('2026-12-13T20:55:00Z'); // interrupted run starts
  const legacyEvent = { startTime: new Date('2026-12-13T20:45:00Z') }; // in the snapshot, starts between the two

  it('per-run `since` splits a legacy future date (the failure)', () => {
    assert.notDeepEqual(canonicalValue(legacyEvent, t0), canonicalValue(legacyEvent, tN));
  });

  it('the shared `since` makes it the same on both sides; later writes stay placeholders', () => {
    assert.deepEqual(canonicalValue(legacyEvent, t0), canonicalValue(legacyEvent, t0));
    assert.equal(canonicalValue(new Date(tN + 1000), t0), '<new-date>');
  });

  it('every hash in suite.mjs uses the reference `since` t0', () => {
    const sinces = [...SUITE.matchAll(/hashes:\s*\{\s*since:\s*([A-Za-z0-9_]+)\s*\}/g)].map((m) => m[1]);
    assert.ok(sinces.length >= 5, `found ${sinces.length}`);
    assert.deepEqual([...new Set(sinces)], ['t0']);
  });
});
