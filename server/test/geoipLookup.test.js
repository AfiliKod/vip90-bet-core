// GeoIP fallback (compliance/geo/geoipLookup.js): MMDB country lookup on a synthetic database built in
// the test, reload when the file changes, a broken or missing file, header vs GeoIP precedence, and the
// guard deciding on a GeoIP country. Pure: no database, no network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCountryMmdb } from './helpers/mmdbWriter.js';
import { createMmdbLookup, createGeoIpLookup, nullLookup, openMmdb, countryOfRecord } from '../src/compliance/geo/geoipLookup.js';
import { resolveLocation } from '../src/compliance/geo/policy.js';
import { parseGeoTrust } from '../src/compliance/geo/trust.js';
import { createGeoGuard } from '../src/compliance/geo/guard.js';
import { mergeRules } from '../src/compliance/rules.js';

const quiet = { info() {}, warn() {}, error() {} };
let dir;
let dbPath;

const FIRST = [
  { cidr: '203.0.113.0/24', country: 'DE' },
  { cidr: '198.51.100.0/24', country: 'IR' },
  { cidr: '2001:db8::/32', country: 'FR' },
];
const SECOND = [
  { cidr: '203.0.113.0/24', country: 'US' },
  { cidr: '198.51.100.0/24', country: 'IR' },
];

async function writeDb(networks, mtimeSec, opts) {
  await fs.writeFile(dbPath, buildCountryMmdb(networks, opts));
  await fs.utimes(dbPath, mtimeSec, mtimeSec);
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'geoip-test-'));
  dbPath = path.join(dir, 'country.mmdb');
});
after(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

test('reader: synthetic MMDB opens; IPv4, IPv6, unknown and private addresses', () => {
  const reader = openMmdb(buildCountryMmdb(FIRST));
  assert.equal(countryOfRecord(reader.get('203.0.113.77')), 'DE');
  assert.equal(countryOfRecord(reader.get('198.51.100.1')), 'IR');
  assert.equal(countryOfRecord(reader.get('2001:db8:1::5')), 'FR');
  assert.equal(reader.get('192.0.2.1'), null);
  assert.equal(reader.get('10.0.0.1'), null);
  assert.equal(reader.metadata.buildEpoch.toISOString().slice(0, 10), '2026-01-01');
  // A record with only registered_country still yields a country (GeoIP2 layout).
  assert.equal(countryOfRecord({ registered_country: { iso_code: 'nl' } }), 'NL');
  // A database that is not a country database is refused.
  assert.throws(() => openMmdb(buildCountryMmdb(FIRST, { databaseType: 'GeoLite2-ASN' })), /not a country database/);
  assert.throws(() => openMmdb(Buffer.from('not an mmdb')));
});

test('config: no GEOIP_DB_PATH → the stub (today\'s behaviour: unknown)', async () => {
  assert.equal(createGeoIpLookup({ env: {} }), nullLookup);
  assert.equal(createGeoIpLookup({ env: { GEOIP_DB_PATH: '  ' } }), nullLookup);
  assert.deepEqual(await nullLookup.lookup('203.0.113.1'), { country: null, region: null });
  const configured = createGeoIpLookup({ env: { GEOIP_DB_PATH: path.join(dir, 'absent.mmdb') }, log: quiet });
  assert.equal(configured.name, 'geoip');
  assert.deepEqual(await configured.lookup('203.0.113.1'), { country: null, region: null }, 'a missing file answers unknown');
  assert.equal(configured.status().loaded, false);
  assert.match(configured.status().error, /ENOENT/);
});

test('lookup: answers from the file and reloads it when it changes (mtime), without a restart', async () => {
  await writeDb(FIRST, 1_700_000_000);
  let clock = 0;
  const lookup = createMmdbLookup({ path: dbPath, checkIntervalMs: 1000, now: () => clock, log: quiet });
  assert.deepEqual(await lookup.lookup('203.0.113.9'), { country: 'DE', region: null });
  assert.equal((await lookup.lookup('192.0.2.1')).country, null);
  assert.equal((await lookup.lookup('not-an-ip')).country, null);
  assert.equal(lookup.status().buildDate, '2026-01-01');

  // New file: not seen before the check interval elapses, seen after it.
  await writeDb(SECOND, 1_700_000_100, { buildEpoch: 1_769_904_000 });
  clock = 500;
  assert.equal((await lookup.lookup('203.0.113.9')).country, 'DE', 'checked at most once per interval');
  clock = 1500;
  assert.equal((await lookup.lookup('203.0.113.9')).country, 'US', 'reloaded after the mtime changed');
  assert.equal(lookup.status().buildDate, '2026-02-01');

  // A broken replacement keeps the loaded database; a later good one is picked up.
  await fs.writeFile(dbPath, Buffer.from('garbage'));
  await fs.utimes(dbPath, 1_700_000_200, 1_700_000_200);
  clock = 3000;
  assert.equal((await lookup.lookup('203.0.113.9')).country, 'US');
  assert.match(lookup.status().error, /does not open/);
  await writeDb(FIRST, 1_700_000_300);
  clock = 4500;
  assert.equal((await lookup.lookup('203.0.113.9')).country, 'DE');
  assert.equal(lookup.status().error, null);

  // The file disappears: the loaded database stays.
  await fs.rm(dbPath);
  clock = 6000;
  assert.equal((await lookup.lookup('203.0.113.9')).country, 'DE');
});

test('precedence: a trusted country header wins; otherwise GeoIP on req.ip (never X-Forwarded-For)', async () => {
  await writeDb(FIRST, 1_700_001_000);
  const lookup = createMmdbLookup({ path: dbPath, checkIntervalMs: 0, log: quiet });
  const trusted = parseGeoTrust({ trustCountryHeader: 'true' });
  const untrusted = parseGeoTrust({});
  const req = (headers, ip = '198.51.100.7') => ({ headers, ip, socket: { remoteAddress: '127.0.0.1' } });

  assert.deepEqual(await resolveLocation(req({ 'cf-ipcountry': 'DE' }), trusted, lookup),
    { country: 'DE', region: null, source: 'cf-header', headerIgnored: false });
  const ignored = await resolveLocation(req({ 'cf-ipcountry': 'DE' }), untrusted, lookup);
  assert.equal(ignored.country, 'IR');
  assert.equal(ignored.source, 'geoip');
  assert.equal(ignored.headerIgnored, true);
  const noHeader = await resolveLocation(req({}), trusted, lookup);
  assert.equal(noHeader.country, 'IR', 'trusted but absent header → GeoIP');
  assert.equal(noHeader.source, 'geoip');
  // req.ip is what Express trust proxy decided; a raw X-Forwarded-For header is not read.
  const spoofed = await resolveLocation(req({ 'x-forwarded-for': '203.0.113.5' }, '198.51.100.7'), untrusted, lookup);
  assert.equal(spoofed.country, 'IR');
  // IPv4-mapped IPv6 peer addresses resolve like IPv4.
  assert.equal((await resolveLocation(req({}, '::ffff:203.0.113.5'), untrusted, lookup)).country, 'DE');
  // Nothing found → unknown.
  assert.equal((await resolveLocation(req({}, '192.0.2.1'), untrusted, lookup)).source, 'none');
});

test('guard: a GeoIP country is enforced like a header country; the decision names the source', async () => {
  await writeDb(FIRST, 1_700_002_000);
  const lookup = createMmdbLookup({ path: dbPath, checkIntervalMs: 0, log: quiet });
  const rules = mergeRules([{ blockedCountries: ['IR'], geoBlock: { mode: 'enforce', unknownCountry: 'allow' } }]);
  const logged = [];
  const guard = createGeoGuard({
    resolvePolicy: async () => ({ rules, policyVersions: { platform: 1, jurisdiction: [], operator: null } }),
    tenantId: () => 'tenant-x',
    trust: async () => parseGeoTrust({}),
    lookup,
    logDecision: async (d, o) => { logged.push({ d, o }); },
    log: quiet,
  });
  const blocked = await guard.evaluate({ headers: {}, ip: '198.51.100.3', socket: {} }, 'register');
  assert.equal(blocked.allow, false);
  assert.equal(blocked.source, 'geoip');
  assert.equal(blocked.country, 'IR');
  assert.equal(logged.length, 1);
  assert.equal(logged[0].d.reasons[0].code, 'COUNTRY_BLOCKED');
  assert.equal((await guard.evaluate({ headers: {}, ip: '203.0.113.3', socket: {} }, 'register')).allow, true);
  const status = await guard.geoIpStatus();
  assert.equal(status.loaded, true);
  assert.equal(status.databaseType, 'DBIP-Country-Lite');
  assert.equal('path' in status, false, 'the platform view never shows the server path');
  assert.deepEqual(await createGeoGuard({ lookup: nullLookup }).geoIpStatus(), { configured: false, loaded: false });
});
