/**
 * The service worker must never answer an API request from a cache.
 *
 * Until 1.7.0 every `/api/*` GET went through a Workbox NetworkFirst rule
 * (10 s network timeout, one-day `api-cache`). When the server answered slowly
 * the browser got yesterday's response: on 2026-12-03 the admin bonus list
 * still showed a forfeited bonus as active. The cache also kept balances and
 * player data in Cache Storage for a day.
 *
 * Browsers that installed the old worker still hold `api-cache`; the worker
 * imports `sw-purge-api-cache.js`, which deletes it on activation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const config = readFileSync(join(CLIENT, 'vite.config.js'), 'utf8');

test('no runtime caching rule matches /api', () => {
  assert.equal(/urlPattern:\s*\/\\\/api/.test(config), false, 'an /api runtimeCaching rule is back');
  assert.equal(config.includes("cacheName: 'api-cache'"), false);
});

test('the worker purges the api-cache left by older workers', () => {
  assert.match(config, /importScripts:\s*\[\s*['"]sw-purge-api-cache\.js['"]\s*\]/);
  const purge = join(CLIENT, 'public/sw-purge-api-cache.js');
  assert.ok(existsSync(purge), 'client/public/sw-purge-api-cache.js missing');
  const src = readFileSync(purge, 'utf8');
  assert.match(src, /addEventListener\(\s*['"]activate['"]/);
  assert.match(src, /caches\.delete\(\s*['"]api-cache['"]\s*\)/);
});
