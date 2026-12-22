// scripts/geoip-update.mjs with a mocked fetch (never the network): month selection and fallback,
// gzip, the database check, atomic replacement and a refused download leaving the target untouched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildCountryMmdb } from '../server/test/helpers/mmdbWriter.js';
import { updateGeoIpDatabase, main, dbipUrl, monthOf, previousMonth, DBIP_BASE_URL } from './geoip-update.mjs';
import { openMmdb, countryOfRecord } from '../server/src/compliance/geo/geoipLookup.js';

let dir;
before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'geoip-update-')); });
after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const NOW = () => new Date(Date.UTC(2026, 0, 2, 4, 0, 0)); // 2026-01-02

/** A fetch that serves only the given URLs; anything else fails the test. */
function mockFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    assert.ok(url.startsWith(`${DBIP_BASE_URL}/`), `unexpected URL ${url}`);
    if (!(url in routes)) return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    const body = routes[url];
    return { ok: true, status: 200, headers: new Headers({ 'content-length': String(body.length) }), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
  };
  impl.calls = calls;
  return impl;
}

const gz = (networks, opts) => zlib.gzipSync(buildCountryMmdb(networks, opts));
const tmpLeftovers = async () => (await fs.readdir(dir)).filter((f) => f.endsWith('.tmp'));

test('months: current UTC month, previous month, URL shape', () => {
  assert.equal(monthOf(NOW()), '2026-01');
  assert.equal(previousMonth('2026-01'), '2025-12');
  assert.equal(previousMonth('2026-07'), '2026-06');
  assert.equal(dbipUrl('2026-01'), 'https://download.db-ip.com/free/dbip-country-lite-2026-01.mmdb.gz');
});

test('downloads the current month, unpacks, verifies and replaces the target atomically', async () => {
  const out = path.join(dir, 'nested', 'country.mmdb');
  const fetch = mockFetch({ [dbipUrl('2026-01')]: gz([{ cidr: '203.0.113.0/24', country: 'DE' }], { buildEpoch: 1_767_312_000 }) });
  const r = await updateGeoIpDatabase({ out, fetch, now: NOW });
  assert.deepEqual(fetch.calls, [dbipUrl('2026-01')]);
  assert.equal(r.month, '2026-01');
  assert.equal(r.buildDate, '2026-01-02');
  const reader = openMmdb(await fs.readFile(out));
  assert.equal(countryOfRecord(reader.get('203.0.113.1')), 'DE');
  assert.deepEqual(await tmpLeftovers(), []);
});

test('falls back to the previous month when the current one is not published yet', async () => {
  const out = path.join(dir, 'fallback.mmdb');
  const fetch = mockFetch({ [dbipUrl('2025-12')]: gz([{ cidr: '198.51.100.0/24', country: 'IR' }]) });
  const r = await updateGeoIpDatabase({ out, fetch, now: NOW });
  assert.deepEqual(fetch.calls, [dbipUrl('2026-01'), dbipUrl('2025-12')]);
  assert.equal(r.month, '2025-12');
  // An explicit month does not fall back.
  await assert.rejects(() => updateGeoIpDatabase({ out, month: '2026-01', fetch: mockFetch({}), now: NOW }), /no database published for 2026-01$/);
  await assert.rejects(() => updateGeoIpDatabase({ out, month: '2026-13', fetch: mockFetch({}), now: NOW }), /YYYY-MM/);
});

test('a download that does not open, or is not a country database, leaves the target untouched', async () => {
  const out = path.join(dir, 'keep.mmdb');
  const good = buildCountryMmdb([{ cidr: '203.0.113.0/24', country: 'DE' }]);
  await fs.writeFile(out, good);
  for (const body of [Buffer.from('<html>error page</html>'), zlib.gzipSync(Buffer.from('nope')), gz([{ cidr: '203.0.113.0/24', country: 'US' }], { databaseType: 'DBIP-ASN-Lite' })]) {
    await assert.rejects(() => updateGeoIpDatabase({ out, fetch: mockFetch({ [dbipUrl('2026-01')]: body }), now: NOW }));
    assert.deepEqual(await fs.readFile(out), good);
  }
  // A server error is not a "not published" answer.
  const failing = async () => ({ ok: false, status: 503, headers: new Headers() });
  await assert.rejects(() => updateGeoIpDatabase({ out, fetch: failing, now: NOW }), /HTTP 503/);
  assert.deepEqual(await fs.readFile(out), good);
  assert.deepEqual(await tmpLeftovers(), []);
});

test('CLI: usage, exit codes, build date and the DB-IP attribution are printed', async () => {
  const lines = [];
  const log = { log: (m) => lines.push(m), error: (m) => lines.push(`ERR ${m}`) };
  assert.equal(await main([], { log }), 2);
  assert.equal(await main(['--bogus'], { log }), 2);
  const out = path.join(dir, 'cli.mmdb');
  const fetch = mockFetch({ [dbipUrl('2026-01')]: gz([{ cidr: '203.0.113.0/24', country: 'DE' }]) });
  lines.length = 0;
  assert.equal(await main(['--out', out], { log, fetch, now: NOW }), 0);
  assert.match(lines[0], /build date 2026-01-01/);
  assert.match(lines[1], /IP Geolocation by DB-IP/);
  assert.equal(await main(['--out', out, '--month', '2025-11'], { log, fetch: mockFetch({}), now: NOW }), 1);
});
