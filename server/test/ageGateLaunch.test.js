// The 18+ gate and the in-house session ceiling on authenticated game launches, over HTTP.
//
// The REAL app (server/src/app.js, single mode) with stand-in game routers in place of the optional
// add-ons (`createApp({ gameRouters })`): the stand-ins authenticate inside, per route, exactly like the
// real casino aggregator and in-house provider routers do. Before the fix the CORE layers in front of
// them (age gate, session limit) ran before that authentication, saw no `req.user` and let every
// launch through without the 18+ check and without beginning an in-house session.
const savedEnv = {};
for (const key of ['NODE_ENV', 'TENANCY_MODE', 'LICENSE_SERVER_URL', 'LICENSE_KEY']) savedEnv[key] = process.env[key];
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'single';
delete process.env.LICENSE_SERVER_URL;
delete process.env.LICENSE_KEY;
process.env.JWT_SECRET ||= 'age-gate-launch-player-secret';
process.env.JWT_REFRESH_SECRET ||= 'age-gate-launch-refresh-secret';
process.env.JWT_STAFF_SECRET ||= 'age-gate-launch-staff-secret';

import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';

const { default: User } = await import('../src/models/User.js');
const { default: InhousePlaySession } = await import('../src/models/InhousePlaySession.js');
const { createApp } = await import('../src/app.js');
const { signAccess } = await import('../src/services/session.js');
const { requireAuth } = await import('../src/middleware/auth.js');
const { setModuleEnabled } = await import('../src/modules/index.js');
const { setGeoGuardForTests, geoBlockRoutes } = await import('../src/middleware/geoBlock.js');
const { authenticateOnce, authenticateRoutes, isRouteAuthenticated } = await import('../src/middleware/routeAuth.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_age_gate_launch';
const mailOf = (local) => [local, 'example.invalid'].join('@');

let server; let base;
const players = {};
// What the stand-in routers saw, per request.
const reached = [];
// Geo-block calls on `play` and the player each saw (an allow-all guard).
const geoSeen = [];

function igamesStandIn() {
  const r = express.Router();
  r.post('/game/launch', requireAuth, (req, res) => { reached.push(`igames:launch:${req.user.id}`); res.json({ ok: true }); });
  r.post('/game/close', requireAuth, (req, res) => { reached.push(`igames:close:${req.user.id}`); res.json({ closed: true }); });
  r.get('/game/session', requireAuth, (req, res) => { reached.push(`igames:session:${req.user.id}`); res.json({ active: false }); });
  r.post(['/callback/:tenantId', '/callback'], (req, res) => { reached.push('igames:callback'); res.json({ ok: true }); });
  return r;
}

function inhouseStandIn() {
  const r = express.Router();
  r.post('/launch', requireAuth, (req, res) => {
    reached.push(`inhouse:launch:${req.user.id}`);
    res.json({ ok: true, restarted: req.inhouseSessionRestarted ?? null });
  });
  // The provider's signed callback: no session (the real router checks the HMAC itself).
  r.post(['/callback/:operatorKey', '/callback'], (req, res) => {
    reached.push(`inhouse:callback:${req.body?.type}`);
    res.json({ approved: true });
  });
  return r;
}

async function post(path, { token, body = {} } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  assert.ok(res.status < 500, `POST ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, body: json, text };
}

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await setModuleEnabled('inhouse-games', true, null);
  setGeoGuardForTests({
    middleware: (action) => (req, res, next) => {
      if (action === 'play') geoSeen.push(req.user?.id ? String(req.user.id) : null);
      next();
    },
  });

  const make = (username, extra = {}) => User.create({ username, email: mailOf(username), password: 'AgeGate#Pass1', balance: 100, ...extra });
  players.noConsent = await make('age_none');
  players.confirmed = await make('age_confirmed', { ageConfirmedAt: new Date() });
  players.verified = await make('age_verified', { ageVerifiedAt: new Date() });
  for (const p of Object.values(players)) p.token = signAccess(p);

  server = createApp({ gameRouters: { igames: igamesStandIn(), inhouseProvider: inhouseStandIn() } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  setGeoGuardForTests();
  server?.closeAllConnections?.();
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const LAUNCHES = ['/api/igames/game/launch', '/api/inhouse-provider/launch'];

describe('18+ gate on authenticated game launches', () => {
  test('a logged-in player without an age record is refused on both launch paths (403 AGE_CONFIRMATION_REQUIRED)', async () => {
    reached.length = 0;
    for (const p of [...LAUNCHES, '/api/inhouse-provider/LAUNCH/']) {
      const res = await post(p, { token: players.noConsent.token, body: { gameId: 'crash' } });
      assert.equal(res.status, 403, `${p}: ${res.text}`);
      assert.equal(res.body.error.code, 'AGE_CONFIRMATION_REQUIRED', p);
    }
    assert.deepEqual(reached, [], 'the refused launches never reached the game routers');
    assert.equal(await InhousePlaySession.countDocuments({ userId: players.noConsent._id }), 0, 'a refused launch begins no session');
  });

  test('a player with a declaration or a verification passes the gate on both launch paths', async () => {
    for (const who of ['confirmed', 'verified']) {
      for (const p of LAUNCHES) {
        const res = await post(p, { token: players[who].token, body: { gameId: 'crash' } });
        assert.equal(res.status, 200, `${who} ${p}: ${res.text}`);
      }
    }
    assert.ok(reached.includes(`igames:launch:${players.confirmed._id}`));
    assert.ok(reached.includes(`inhouse:launch:${players.verified._id}`));
  });

  test('an unauthenticated launch answers 401, not 403', async () => {
    for (const p of LAUNCHES) {
      const res = await post(p, { body: { gameId: 'crash' } });
      assert.equal(res.status, 401, `${p}: ${res.text}`);
    }
    const bad = await post('/api/inhouse-provider/launch', { token: 'not-a-jwt', body: { gameId: 'crash' } });
    assert.equal(bad.status, 401);
  });

  test('closing a game and reading the open session are never blocked by the gate', async () => {
    reached.length = 0;
    assert.equal((await post('/api/igames/game/close', { token: players.noConsent.token })).status, 200);
    const session = await fetch(`${base}/api/igames/game/session`, { headers: { authorization: `Bearer ${players.noConsent.token}` } });
    assert.equal(session.status, 200);
    assert.deepEqual(reached, [`igames:close:${players.noConsent._id}`, `igames:session:${players.noConsent._id}`]);
  });

  test('the provider callbacks (signed, no session) pass the CORE layers untouched', async () => {
    reached.length = 0;
    for (const p of ['/api/inhouse-provider/callback', '/api/inhouse-provider/callback/op-key']) {
      const res = await post(p, { body: { type: 'settle', txnId: 't1', externalPlayerId: String(players.noConsent._id), payout: 1 } });
      assert.equal(res.status, 200, `${p}: ${res.text}`);
    }
    assert.equal((await post('/api/igames/callback', { body: { cmd: 'balance' } })).status, 200);
    assert.deepEqual(reached, ['inhouse:callback:settle', 'inhouse:callback:settle', 'igames:callback']);
  });

  test('the geo-block on launch sees the authenticated player', async () => {
    geoSeen.length = 0;
    for (const p of LAUNCHES) await post(p, { token: players.confirmed.token, body: { gameId: 'crash' } });
    assert.deepEqual(geoSeen, [String(players.confirmed._id), String(players.confirmed._id)]);
  });
});

describe('in-house session ceiling at launch', () => {
  test('a launch that passes the gate begins (then continues) an in-house session', async () => {
    await InhousePlaySession.deleteMany({});
    const first = await post('/api/inhouse-provider/launch', { token: players.confirmed.token, body: { gameId: 'mines' } });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.restarted, false, 'the session layer ran before the router');
    const rows = await InhousePlaySession.find({ userId: players.confirmed._id }).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'active');
    assert.equal(rows[0].gameId, 'mines');

    const again = await post('/api/inhouse-provider/launch', { token: players.confirmed.token, body: { gameId: 'mines' } });
    assert.equal(again.status, 200);
    assert.equal(await InhousePlaySession.countDocuments({ userId: players.confirmed._id }), 1, 'the open session continues');
  });
});

describe('route authentication runs once per request', () => {
  const run = (mw, req) => new Promise((resolve) => { mw(req, {}, (err) => resolve(err)); });

  test('authenticateOnce does not authenticate a request twice and trusts only its own marker', async () => {
    let calls = 0;
    const auth = (req, res, next) => { calls += 1; req.user = { id: 'u1' }; next(); };
    const req = { method: 'POST', path: '/launch', user: { id: 'planted' } };
    assert.equal(isRouteAuthenticated(req), false);
    await run(authenticateOnce(auth), req);
    await run(authenticateOnce(auth), req);
    assert.equal(calls, 1, 'a planted req.user is not trusted, a second wrapper does not authenticate again');
    assert.equal(isRouteAuthenticated(req), true);
  });

  test('a failed authentication is not marked and is passed on', async () => {
    const err = Object.assign(new Error('no'), { status: 401 });
    const req = { method: 'POST', path: '/launch' };
    assert.equal(await run(authenticateOnce((r, s, next) => next(err)), req), err);
    assert.equal(isRouteAuthenticated(req), false);
  });

  test('authenticateRoutes then geoBlockRoutes authenticate once; other routes are not authenticated', async () => {
    let calls = 0;
    const auth = (req, res, next) => { calls += 1; req.user = { id: 'u1' }; next(); };
    setGeoGuardForTests({ middleware: () => (req, res, next) => next() });
    try {
      const pre = authenticateRoutes({ paths: ['/launch'], authenticate: auth });
      const geo = geoBlockRoutes('play', { paths: ['/launch'], authenticate: auth });
      const launch = { method: 'POST', path: '/Launch/' };
      await run(pre, launch);
      await run(geo, launch);
      assert.equal(calls, 1);
      const callback = { method: 'POST', path: '/callback' };
      await run(pre, callback);
      await run(geo, callback);
      assert.equal(calls, 1);
      assert.equal(callback.user, undefined);
    } finally {
      setGeoGuardForTests({
        middleware: (action) => (req, res, next) => {
          if (action === 'play') geoSeen.push(req.user?.id ? String(req.user.id) : null);
          next();
        },
      });
    }
  });
});
