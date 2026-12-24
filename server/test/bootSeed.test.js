// Single-operator boot seeders never run in multi mode (tenant-scoped collections, no tenant at boot: the tenancy
// guard refused each one with `[tenancy] unscoped …` on the soak staging); in single mode each runs and a failing
// one is logged without stopping the others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBootSeed } from '../src/services/bootSeed.js';

const fakeLog = () => { const lines = []; return { lines, log: (...a) => lines.push(['log', a.join(' ')]), error: (...a) => lines.push(['error', a.join(' ')]) }; };

test('multi mode: no seeder runs, one info line', async () => {
  const ran = [];
  const log = fakeLog();
  const r = await runBootSeed({ mode: 'multi', seeders: [{ name: 'a', run: async () => ran.push('a') }, { name: 'b', run: async () => ran.push('b') }], log });
  assert.deepEqual(r, { skipped: true, failed: [] });
  assert.deepEqual(ran, []);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0][1], /multi mode: 2 single-operator default seeders skipped/);
});

test('single mode: every seeder runs; a failure (sync or async) is logged by name, the others still run', async () => {
  const ran = [];
  const log = fakeLog();
  const r = await runBootSeed({
    mode: 'single',
    seeders: [
      { name: 'ok', run: async () => ran.push('ok') },
      { name: 'rejects', run: async () => { throw new Error('boom'); } },
      { name: 'throws', run: () => { throw new Error('sync'); } },
      { name: 'later', run: async () => ran.push('later') },
    ],
    log,
  });
  assert.deepEqual(ran.sort(), ['later', 'ok']);
  assert.deepEqual(r.failed.sort(), ['rejects', 'throws']);
  assert.ok(log.lines.some(([k, l]) => k === 'error' && l === 'rejects error: boom'));
});
