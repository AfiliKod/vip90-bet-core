import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import brandingRoutes from '../src/routes/branding.js';
import { setGeoGuardForTests } from '../src/middleware/geoBlock.js';
import { createGeoGuard } from '../src/compliance/geo/guard.js';
import { createMmdbLookup, nullLookup } from '../src/compliance/geo/geoipLookup.js';
import { buildCountryMmdb } from './helpers/mmdbWriter.js';

const quiet = { info() {}, warn() {}, error() {} };
let tmpDir;
let server;
let baseUrl;

before(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'branding-geoip-'));
  const app = express();
  app.use('/api/branding', brandingRoutes);
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(() => {
  setGeoGuardForTests(null);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

test('GET /api/branding sets geoipAttribution=false when no GeoIP database is configured', async () => {
  setGeoGuardForTests(createGeoGuard({ lookup: nullLookup, logDecision: null, log: quiet }));
  const res = await fetch(`${baseUrl}/api/branding`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.geoipAttribution, false);
});

test('GET /api/branding sets geoipAttribution=true when a DB-IP country MMDB is loaded', async () => {
  const dbPath = path.join(tmpDir, 'dbip-country-lite.mmdb');
  await fs.writeFile(
    dbPath,
    buildCountryMmdb([{ cidr: '203.0.113.0/24', country: 'DE' }], { databaseType: 'DBIP-Country-Lite' }),
  );
  const lookup = createMmdbLookup({ path: dbPath, checkIntervalMs: 0, log: quiet });
  setGeoGuardForTests(createGeoGuard({ lookup, logDecision: null, log: quiet }));

  const res = await fetch(`${baseUrl}/api/branding`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.geoipAttribution, true);
});

test('GET /api/branding sets geoipAttribution=false when a non-DB-IP MMDB or missing file is configured', async () => {
  const maxmindPath = path.join(tmpDir, 'geolite2-country.mmdb');
  await fs.writeFile(
    maxmindPath,
    buildCountryMmdb([{ cidr: '203.0.113.0/24', country: 'DE' }], { databaseType: 'GeoLite2-Country' }),
  );
  setGeoGuardForTests(createGeoGuard({
    lookup: createMmdbLookup({ path: maxmindPath, checkIntervalMs: 0, log: quiet }),
    logDecision: null,
    log: quiet,
  }));
  let res = await fetch(`${baseUrl}/api/branding`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).geoipAttribution, false);

  setGeoGuardForTests(createGeoGuard({
    lookup: createMmdbLookup({ path: path.join(tmpDir, 'missing.mmdb'), checkIntervalMs: 0, log: quiet }),
    logDecision: null,
    log: quiet,
  }));
  res = await fetch(`${baseUrl}/api/branding`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).geoipAttribution, false);
});
