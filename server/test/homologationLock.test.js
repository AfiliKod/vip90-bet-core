// HOMOLOGATION_MODE: server-side lock of every real-money route and the
// public environment descriptor used by the client banner.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  HOMOLOGATION_LOCK_CODE, HOMOLOGATION_LOCKED_ROUTES, isHomologationMode, isLockedRoute,
  createHomologationLock, describeEnvironment,
} from '../src/middleware/homologationLock.js';

async function withApp(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(r => server.close(r)); }
}

describe('isHomologationMode', () => {
  it('only the literal "true" turns it on', () => {
    assert.equal(isHomologationMode({ HOMOLOGATION_MODE: 'true' }), true);
    assert.equal(isHomologationMode({ HOMOLOGATION_MODE: ' TRUE ' }), true);
    for (const v of [undefined, '', 'false', '1', 'yes', 'on']) assert.equal(isHomologationMode({ HOMOLOGATION_MODE: v }), false, String(v));
  });
});

describe('isLockedRoute', () => {
  it('locks every listed route', () => {
    for (const r of HOMOLOGATION_LOCKED_ROUTES) assert.equal(isLockedRoute(r.method, r.path), true, `${r.method} ${r.path}`);
  });
  it('resists case, trailing slashes, duplicate slashes and query strings', () => {
    assert.equal(isLockedRoute('post', '/API/Transactions/Deposit/'), true);
    assert.equal(isLockedRoute('POST', '/api//transactions/deposit?amount=1'), true);
    assert.equal(isLockedRoute('POST', '/api/slikair/webhook/anything'), true);
  });
  it('leaves reads and staff corrections alone', () => {
    assert.equal(isLockedRoute('GET', '/api/transactions/deposit'), false);
    assert.equal(isLockedRoute('GET', '/api/users/me/transactions'), false);
    assert.equal(isLockedRoute('PATCH', '/api/admin/users/abc/balance'), false);
    assert.equal(isLockedRoute('POST', '/api/transactions/depositx'), false);
  });
});

describe('createHomologationLock middleware', () => {
  function app(enabled) {
    const a = express();
    a.use(createHomologationLock({ enabled }));
    a.all(/.*/, (req, res) => res.status(200).json({ reached: true }));
    return a;
  }
  it('answers 403 with a machine code before any handler when enabled', async () => {
    await withApp(app(true), async base => {
      const r = await fetch(`${base}/api/transactions/deposit`, { method: 'POST' });
      assert.equal(r.status, 403);
      const body = await r.json();
      assert.equal(body.error.code, HOMOLOGATION_LOCK_CODE);
      assert.equal(body.reached, undefined);
      const ok = await fetch(`${base}/api/users/me`);
      assert.equal(ok.status, 200);
    });
  });
  it('is a no-op when disabled (existing installs unchanged)', async () => {
    await withApp(app(false), async base => {
      const r = await fetch(`${base}/api/transactions/deposit`, { method: 'POST' });
      assert.equal(r.status, 200);
    });
  });
  it('cannot be switched off by the client', async () => {
    await withApp(app(true), async base => {
      const r = await fetch(`${base}/api/transactions/withdraw?homologation=false`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-demo-mode': 'false', 'x-homologation': 'false' },
        body: JSON.stringify({ homologation: false, demo: false }),
      });
      assert.equal(r.status, 403);
    });
  });
});

describe('describeEnvironment', () => {
  it('reports the lock and never claims real money in homologation', () => {
    assert.deepEqual(describeEnvironment({ HOMOLOGATION_MODE: 'true' }), { homologation: true, realMoney: false, paymentsLocked: true });
    assert.deepEqual(describeEnvironment({}), { homologation: false, realMoney: null, paymentsLocked: false });
  });
});

describe('createApp() wiring', () => {
  let prev;
  before(() => { prev = process.env.HOMOLOGATION_MODE; });
  after(() => { if (prev === undefined) delete process.env.HOMOLOGATION_MODE; else process.env.HOMOLOGATION_MODE = prev; });

  it('locks real payment routes and exposes /api/demo/environment', async () => {
    process.env.HOMOLOGATION_MODE = 'true';
    const { createApp } = await import('../src/app.js');
    await withApp(createApp(), async base => {
      for (const r of HOMOLOGATION_LOCKED_ROUTES) {
        const res = await fetch(`${base}${r.path}`, { method: r.method, headers: { 'content-type': 'application/json' }, body: r.method === 'GET' ? undefined : '{}' });
        assert.equal(res.status, 403, `${r.method} ${r.path}`);
        assert.equal((await res.json()).error.code, HOMOLOGATION_LOCK_CODE);
      }
      const env = await fetch(`${base}/api/demo/environment`);
      assert.equal(env.status, 200);
      assert.equal(env.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await env.json(), { homologation: true, realMoney: false, paymentsLocked: true });
    });
  });

  it('without the flag the lock does not answer (auth still applies)', async () => {
    process.env.HOMOLOGATION_MODE = 'false';
    const { createApp } = await import('../src/app.js');
    await withApp(createApp(), async base => {
      const res = await fetch(`${base}/api/transactions/deposit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.notEqual(res.status, 403);
      assert.equal(res.status, 401);
    });
  });
});
