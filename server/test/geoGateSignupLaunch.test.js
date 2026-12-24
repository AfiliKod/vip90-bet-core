// Geo-block on social and wallet sign-up and on game launch, per tenant, over HTTP.
//
// TENANCY_MODE=multi, two tenants on two hosts, the REAL app (server/src/app.js) for the sign-up
// routes. Tenant A enforces, tenant B only reports; both block IR. The country comes from a synthetic
// GeoIP database (127.0.0.0/8 → IR) built in the test, so the requests from 127.0.0.1 resolve to IR
// through the GeoIP fallback; one case trusts a CF-IPCountry header instead (header beats GeoIP).
//
// Game launch: the launch routes of the casino aggregator and the in-house provider are mounted by
// app.js from GAME_LAUNCH_ROUTES with geoBlockRoutes; the provider routers themselves are optional
// add-ons, so the same mount (same table, real requireAuth, real guard) is driven here with stand-in
// routers.
const savedEnv = {};
for (const key of ['NODE_ENV', 'TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'ADMIN_ALLOWED_IPS', 'CLIENT_URL', 'TELEGRAM_LOGIN_BOT_TOKEN', 'GEOIP_DB_PATH']) {
  savedEnv[key] = process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.CLIENT_URL = 'https://platform.geo-gate.example.com';
process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'geo-gate-test-bot-token';
process.env.JWT_SECRET ||= 'geo-gate-player-secret';
process.env.JWT_REFRESH_SECRET ||= 'geo-gate-refresh-secret';
process.env.JWT_STAFF_SECRET ||= 'geo-gate-staff-secret';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'c'.repeat(64);
delete process.env.ADMIN_ALLOWED_IPS;
delete process.env.GEOIP_DB_PATH;

import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';
import { ethers } from 'ethers';
import { buildCountryMmdb } from './helpers/mmdbWriter.js';

const { default: User } = await import('../src/models/User.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { default: ComplianceDecision } = await import('../src/models/ComplianceDecision.js');
const { runWithTenant, runAsPlatform } = await import('../src/tenancy/context.js');
const { createApp } = await import('../src/app.js');
const { clearDomainHostCache } = await import('../src/middleware/tenantHost.js');
const { signAccess } = await import('../src/services/session.js');
const { setOAuthState } = await import('../src/services/socialAuth.js');
const svc = await import('../src/compliance/service.js');
const { createGeoGuard } = await import('../src/compliance/geo/guard.js');
const { createMmdbLookup } = await import('../src/compliance/geo/geoipLookup.js');
const { parseGeoTrust } = await import('../src/compliance/geo/trust.js');
const { setGeoGuardForTests, geoBlockRoutes, GAME_LAUNCH_ROUTES } = await import('../src/middleware/geoBlock.js');
const { requireAuth } = await import('../src/middleware/auth.js');
const { errorHandler } = await import('../src/middleware/error.js');
const { default: userUniqueMigration } = await import('../migrations/0010_tenancy_user_unique_per_tenant.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_geo_gate';
const TA = new mongoose.Types.ObjectId();
const TB = new mongoose.Types.ObjectId();
const HOST = { A: 'one.geo-gate.example.com', B: 'two.geo-gate.example.com' };
const TENANT = { A: TA, B: TB };
const quiet = { info() {}, warn() {}, error() {} };
// Test identities are built at runtime: the public tree carries no address literals.
const mailOf = (local) => [local, 'example.invalid'].join('@');

let server; let port; let dir;
let trustHeader = false;

/** Real HTTP request on 127.0.0.1 with a Host header; a 5xx is a failure. */
function request(p, host, { method = 'GET', body, token, headers: extra = {}, to = () => port } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host, ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port: to(), path: p, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        assert.ok(res.statusCode < 500, `${method} ${p} (Host: ${host}) answered ${res.statusCode}: ${text.slice(0, 400)}`);
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, text, body: json, location: res.headers.location || '' });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const geoRows = (tenant, source) => runWithTenant(tenant, () => ComplianceDecision.find({ tenantId: tenant, source }).sort({ createdAt: 1 }).lean());
const countUsers = (tenant, filter) => runWithTenant(tenant, () => User.countDocuments(filter));

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await userUniqueMigration.up();
  clearDomainHostCache();
  await Tenant.create([
    { _id: TA, key: 'geo-gate-a', name: 'Geo A', status: 'active' },
    { _id: TB, key: 'geo-gate-b', name: 'Geo B', status: 'active' },
  ]);
  await Domain.create([
    { host: HOST.A, tenantId: TA, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
    { host: HOST.B, tenantId: TB, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
  ]);
  await svc.writePolicy({ level: 'operator', tenantId: TA, rules: { blockedCountries: ['IR'], geoBlock: { mode: 'enforce' } } });
  await svc.writePolicy({ level: 'operator', tenantId: TB, rules: { blockedCountries: ['IR'], geoBlock: { mode: 'report' } } });

  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'geo-gate-'));
  const dbPath = path.join(dir, 'country.mmdb');
  await fs.writeFile(dbPath, buildCountryMmdb([
    { cidr: '127.0.0.0/8', country: 'IR' },
    { cidr: '::1/128', country: 'IR' },
  ]));
  setGeoGuardForTests(createGeoGuard({
    lookup: createMmdbLookup({ path: dbPath, checkIntervalMs: 0, log: quiet }),
    trust: async () => parseGeoTrust({ trustCountryHeader: trustHeader ? 'true' : 'false' }),
    log: quiet,
  }));

  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = server.address().port;
});

after(async () => {
  setGeoGuardForTests();
  await new Promise((resolve) => setTimeout(resolve, 100));
  server?.closeAllConnections?.();
  if (server) await new Promise((resolve) => server.close(resolve));
  clearDomainHostCache();
  await fs.rm(dir, { recursive: true, force: true });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// ── wallet (SIWE) ────────────────────────────────────────────────────────

async function walletLogin(site, wallet, extraHeaders) {
  const address = wallet.address.toLowerCase();
  const nonce = await request('/api/auth/wallet/nonce', HOST[site], { method: 'POST', body: { address } });
  assert.equal(nonce.status, 200, nonce.text);
  const signature = await wallet.signMessage(nonce.body.message);
  return request('/api/auth/wallet/login', HOST[site], { method: 'POST', body: { address, signature, message: nonce.body.message }, headers: extraHeaders });
}

describe('wallet sign-up is geo-blocked like registration; wallet sign-in is not', () => {
  test('enforce (A): a new wallet is refused and no account is created; report (B): created and logged', async () => {
    const wallet = ethers.Wallet.createRandom();
    const a = await walletLogin('A', wallet);
    assert.equal(a.status, 403, a.text);
    assert.equal(a.body.error.code, 'GEO_BLOCKED');
    assert.equal(await countUsers(TA, { walletAddress: wallet.address.toLowerCase() }), 0);

    const b = await walletLogin('B', wallet);
    assert.equal(b.status, 200, b.text);
    assert.ok(b.body.accessToken);
    assert.equal(await countUsers(TB, { walletAddress: wallet.address.toLowerCase() }), 1);

    const rowsA = await geoRows(TA, 'geo.register');
    const rowsB = await geoRows(TB, 'geo.register');
    assert.equal(rowsA.length, 1);
    assert.equal(rowsA[0].allowed, false);
    assert.equal(rowsA[0].reasons[0].code, 'COUNTRY_BLOCKED');
    assert.equal(rowsA[0].policyVersions.operator, 1);
    assert.equal(rowsB.length, 1);
    assert.equal(rowsB[0].allowed, true);
    assert.match(rowsB[0].reasons[0].rule, /\(report\)$/);
  });

  test('enforce (A): an existing wallet account signs in (login is never geo-blocked)', async () => {
    const wallet = ethers.Wallet.createRandom();
    await runWithTenant(TA, () => User.create({
      username: `w_${wallet.address.slice(2, 10).toLowerCase()}`, email: mailOf(`${wallet.address.toLowerCase()}.web3`),
      password: crypto.randomBytes(16).toString('hex'), walletAddress: wallet.address.toLowerCase(), emailVerified: true,
    }));
    const before = (await geoRows(TA, 'geo.register')).length;
    const res = await walletLogin('A', wallet);
    assert.equal(res.status, 200, res.text);
    assert.equal((await geoRows(TA, 'geo.register')).length, before, 'no geo decision for a sign-in');
  });

  test('a trusted country header takes precedence over GeoIP', async () => {
    trustHeader = true;
    try {
      const wallet = ethers.Wallet.createRandom();
      const res = await walletLogin('A', wallet, { 'cf-ipcountry': 'DE' });
      assert.equal(res.status, 200, res.text);
      const blocked = await walletLogin('A', ethers.Wallet.createRandom(), { 'cf-ipcountry': 'IR' });
      assert.equal(blocked.status, 403);
    } finally {
      trustHeader = false;
    }
  });
});

// ── Telegram and Google ──────────────────────────────────────────────────

function telegramQuery(id, state) {
  const data = { id: String(id), first_name: 'Geo', username: `geo${id}`, auth_date: String(Math.floor(Date.now() / 1000)) };
  const check = Object.keys(data).sort().map((k) => `${k}=${data[k]}`).join('\n');
  const secret = crypto.createHash('sha256').update(process.env.TELEGRAM_LOGIN_BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...data, hash, state }).toString();
}

async function telegramCallback(site, id) {
  const st = await request('/api/auth/telegram/widget-state', HOST[site]);
  assert.equal(st.status, 200, st.text);
  return request(`/api/auth/telegram/callback?${telegramQuery(id, st.body.state)}`, HOST[site]);
}

describe('Telegram sign-up is geo-blocked; Telegram sign-in is not', () => {
  test('enforce (A) refuses a new account, report (B) creates it; an existing account at A signs in', async () => {
    const a = await telegramCallback('A', 7001);
    assert.equal(a.status, 302);
    assert.match(a.location, /\/auth\/callback\?error=geo_blocked$/);
    assert.equal(await countUsers(TA, { telegramId: '7001' }), 0);

    const b = await telegramCallback('B', 7001);
    assert.match(b.location, /\/auth\/callback\?token=/);
    assert.equal(await countUsers(TB, { telegramId: '7001' }), 1);

    await runWithTenant(TA, () => User.create({
      username: 'tg_existing', email: mailOf('7002.telegram'), password: crypto.randomBytes(16).toString('hex'),
      telegramId: '7002', emailVerified: true,
    }));
    const existing = await telegramCallback('A', 7002);
    assert.match(existing.location, /\/auth\/callback\?token=/);
    assert.ok((await geoRows(TA, 'geo.register')).some((r) => r.allowed === false));
    assert.ok((await geoRows(TB, 'geo.register')).every((r) => r.allowed === true));
  });
});

describe('Google sign-up is geo-blocked; Google sign-in is not', () => {
  const realFetch = globalThis.fetch;
  let profile;
  before(() => {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'test-token' }), { status: 200 });
      if (u === 'https://www.googleapis.com/oauth2/v2/userinfo') return new Response(JSON.stringify(profile), { status: 200 });
      return realFetch(url, init);
    };
  });
  after(() => { globalThis.fetch = realFetch; });

  const googleCallback = async (site) => {
    const state = await runWithTenant(TENANT[site], () => setOAuthState('google'));
    return request(`/api/auth/google/callback?code=c&state=${state}`, HOST[site]);
  };

  test('enforce (A) refuses a new account, report (B) creates it; a linked account at A signs in', async () => {
    profile = { id: 'g-901', email: mailOf('geo.google'), verified_email: true, name: 'Geo' };
    const a = await googleCallback('A');
    assert.match(a.location, /\/auth\/callback\?error=geo_blocked$/);
    assert.equal(await countUsers(TA, { googleId: 'g-901' }), 0);
    const b = await googleCallback('B');
    assert.match(b.location, /\/auth\/callback\?token=/);
    assert.equal(await countUsers(TB, { googleId: 'g-901' }), 1);

    profile = { id: 'g-902', email: mailOf('geo.linked'), verified_email: true, name: 'Linked' };
    await runWithTenant(TA, () => User.create({
      username: 'google_linked', email: mailOf('geo.linked'), password: crypto.randomBytes(16).toString('hex'),
      googleId: 'g-902', emailVerified: true,
    }));
    const linked = await googleCallback('A');
    assert.match(linked.location, /\/auth\/callback\?token=/);
  });
});

// ── game launch ──────────────────────────────────────────────────────────

describe('game launch (casino aggregator and in-house provider) is geo-blocked as play', () => {
  let launchServer; let launchPort;
  const players = {};

  before(async () => {
    // Same mount shape as app.js: tenant context, then per mount the gate from GAME_LAUNCH_ROUTES with
    // the real requireAuth, then the (stand-in) provider router.
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      const site = Object.keys(HOST).find((k) => HOST[k] === req.headers.host?.split(':')[0]);
      req.tenant = { id: String(TENANT[site]) };
      runWithTenant(TENANT[site], next);
    });
    for (const mount of Object.keys(GAME_LAUNCH_ROUTES)) {
      const router = express.Router();
      router.post(['/launch', '/game/launch', '/game/close'], requireAuth, (req, res) => res.json({ ok: true, path: req.path }));
      router.get('/launch', (req, res) => res.json({ ok: true }));
      app.use(mount, geoBlockRoutes('play', { paths: GAME_LAUNCH_ROUTES[mount], authenticate: requireAuth }), router);
    }
    app.use(errorHandler);
    launchServer = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => launchServer.once('listening', resolve));
    launchPort = launchServer.address().port;
    for (const site of ['A', 'B']) {
      const user = await runWithTenant(TENANT[site], () => User.create({
        username: `launch_${site.toLowerCase()}`, email: mailOf(`launch.${site.toLowerCase()}`), password: 'Launch#Pass1',
      }));
      players[site] = { user, token: signAccess(user) };
    }
  });
  after(async () => {
    launchServer?.closeAllConnections?.();
    if (launchServer) await new Promise((resolve) => launchServer.close(resolve));
  });

  const launch = (site, p, opts = {}) => request(p, HOST[site], { method: 'POST', body: {}, token: players[site].token, to: () => launchPort, ...opts });

  test('app.js gates both provider launch paths', () => {
    assert.deepEqual(GAME_LAUNCH_ROUTES, { '/api/igames': ['/game/launch'], '/api/inhouse-provider': ['/launch'] });
  });

  test('enforce (A): both launches refused with GEO_BLOCKED; closing a game is not gated', async () => {
    for (const p of ['/api/igames/game/launch', '/api/inhouse-provider/launch', '/api/inhouse-provider/LAUNCH/']) {
      const res = await launch('A', p);
      assert.equal(res.status, 403, `${p}: ${res.text}`);
      assert.equal(res.body.error.code, 'GEO_BLOCKED');
    }
    assert.equal((await launch('A', '/api/igames/game/close')).status, 200);
    assert.equal((await request('/api/inhouse-provider/launch', HOST.A, { to: () => launchPort })).status, 200, 'GET is untouched');
    const unauth = await launch('A', '/api/inhouse-provider/launch', { token: null });
    assert.equal(unauth.status, 401, 'no session: the router\'s 401, not a geo decision');
    const rows = await geoRows(TA, 'geo.play');
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.allowed === false && String(r.subjectId) === String(players.A.user._id)));
  });

  test('report (B): both launches go through and are logged as would-be refusals', async () => {
    for (const p of ['/api/igames/game/launch', '/api/inhouse-provider/launch']) {
      const res = await launch('B', p);
      assert.equal(res.status, 200, `${p}: ${res.text}`);
    }
    const rows = await geoRows(TB, 'geo.play');
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.allowed === true && /\(report\)$/.test(r.reasons[0].rule)));
    // Tenant isolation of the decision log: nothing of B's in A's log and vice versa.
    const all = await runAsPlatform('geo-gate test', () => ComplianceDecision.find({ source: 'geo.play' }).lean());
    assert.deepEqual([...new Set(all.map((r) => String(r.tenantId)))].sort(), [String(TA), String(TB)].sort());
    assert.equal(all.filter((r) => String(r.tenantId) === String(TB)).length, 2);
  });
});
