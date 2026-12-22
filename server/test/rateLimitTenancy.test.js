/**
 * Rate limits per tenant (middleware/rateLimit.js `buildLimiter`): in multi mode a tenant-scoped limiter
 * counts per tenant + IP, behind a platform-wide per-IP ceiling; single mode keeps the IP key and no ceiling.
 * Real express-rate-limit over HTTP, counters in the shared store's in-memory implementation (the same code
 * path as Redis) so the keys can be inspected.
 * Run: node --test server/test/rateLimitTenancy.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { buildLimiter, IP_CEILING_MULTIPLIER, tenantKeyPart } from '../src/middleware/rateLimit.js';
import { SharedRateLimitStore } from '../src/scale/rateLimitStore.js';
import { createMemoryStore } from '../src/scale/sharedStore.js';

/** A shared store that records the keys it is asked to count. */
function recordingStore() {
  const shared = createMemoryStore();
  const keys = new Set();
  const incr = shared.incr.bind(shared);
  shared.incr = (key, opts) => { keys.add(key); return incr(key, opts); };
  return { shared, keys, store: (name) => ({ store: new SharedRateLimitStore({ name, store: () => shared }), passOnStoreError: true }) };
}

/**
 * One app server; the tenant comes from `x-test-tenant` (standing in for host resolution, which sets
 * req.tenant before any limiter), absent = the platform host.
 */
async function serve(limiter) {
  const app = express();
  app.use((req, res, next) => {
    const t = req.get('x-test-tenant');
    req.tenant = t ? { id: t } : null;
    next();
  });
  app.use(limiter);
  app.get('/*', (req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = async (tenant, path = '/x') => (await fetch(base + path, { headers: tenant ? { 'x-test-tenant': tenant } : {} })).status;
  return { hit, close: () => server.close() };
}

const opts = (extra = {}) => ({ windowMs: 60_000, max: 3, standardHeaders: true, legacyHeaders: false, ...extra });

test('multi: two tenants, same IP, separate budgets', async () => {
  const rec = recordingStore();
  const app = await serve(buildLimiter('login', opts(), { tenancyMode: () => 'multi', store: rec.store }));
  try {
    const a = [];
    for (let i = 0; i < 4; i += 1) a.push(await app.hit('tenant-a'));
    assert.deepEqual(a, [200, 200, 200, 429], 'A runs out of its own budget');
    const b = [];
    for (let i = 0; i < 4; i += 1) b.push(await app.hit('tenant-b'));
    assert.deepEqual(b, [200, 200, 200, 429], 'A used none of B\'s budget');
    assert.ok([...rec.keys].some((k) => k.startsWith('rl:login:t:tenant-a|')));
    assert.ok([...rec.keys].some((k) => k.startsWith('rl:login:t:tenant-b|')));
    assert.ok([...rec.keys].some((k) => k.startsWith('rl:login-ip-ceiling:') && !k.includes('|')), 'the ceiling is keyed by IP only');
  } finally {
    app.close();
  }
});

test('multi: the platform-wide per-IP ceiling still trips when one IP spreads over many tenants', async () => {
  // Limit 2 per tenant, ceiling 2 × 2 = 4 per IP.
  const app = await serve(buildLimiter('spin', opts({ max: 2 }), { tenancyMode: () => 'multi', store: recordingStore().store, ceilingMultiplier: 2 }));
  try {
    const statuses = [];
    for (const t of ['a', 'a', 'b', 'b', 'c', 'd']) statuses.push(await app.hit(t));
    assert.deepEqual(statuses, [200, 200, 200, 200, 429, 429], 'C and D are fresh tenants, but the IP is over its ceiling');
  } finally {
    app.close();
  }
});

test('the ceiling is a multiple of the per-tenant limit (default) and follows the limiter\'s skip rule', async () => {
  assert.equal(IP_CEILING_MULTIPLIER, 4);
  const limiter = buildLimiter('global', opts({ max: 1, skip: (req) => req.path === '/health' }), {
    tenancyMode: () => 'multi', store: recordingStore().store,
  });
  const app = await serve(limiter);
  try {
    const statuses = [];
    // Four tenants use one request each: exactly the default ceiling (4 × 1); the fifth tenant is refused.
    for (const t of ['a', 'b', 'c', 'd', 'e']) statuses.push(await app.hit(t));
    assert.deepEqual(statuses, [200, 200, 200, 200, 429]);
    assert.equal(await app.hit('f', '/health'), 200, 'a skipped path is skipped by the ceiling too');
  } finally {
    app.close();
  }
});

test('multi: the platform host (no tenant) has its own bucket', async () => {
  const app = await serve(buildLimiter('global', opts({ max: 1 }), { tenancyMode: () => 'multi', store: recordingStore().store }));
  try {
    assert.equal(await app.hit('tenant-a'), 200);
    assert.equal(await app.hit('tenant-a'), 429);
    assert.equal(await app.hit(null), 200, 'platform staff traffic does not share a tenant\'s budget');
    assert.equal(tenantKeyPart({ tenant: null }), 'platform');
    assert.equal(tenantKeyPart({ tenant: { id: 'abc' } }), 't:abc');
  } finally {
    app.close();
  }
});

test('single mode unchanged: keyed by IP only, no ceiling counter', async () => {
  const rec = recordingStore();
  const app = await serve(buildLimiter('login', opts(), { tenancyMode: () => 'single', store: rec.store }));
  try {
    const statuses = [];
    // The tenant never varies in single mode; even if it did, the key is the IP as before.
    for (const t of ['default', 'default', 'other', 'default']) statuses.push(await app.hit(t));
    assert.deepEqual(statuses, [200, 200, 200, 429]);
    assert.ok([...rec.keys].every((k) => k.startsWith('rl:login:') && !k.includes('|')), `IP keys only: ${[...rec.keys]}`);
    assert.ok(![...rec.keys].some((k) => k.startsWith('rl:login-ip-ceiling:')), 'no ceiling in single mode');
  } finally {
    app.close();
  }
});

test('scope ip: per IP across tenants; an unknown scope is a programming error', async () => {
  const app = await serve(buildLimiter('igames-callback', opts({ max: 2 }), { scope: 'ip', tenancyMode: () => 'multi', store: recordingStore().store }));
  try {
    const statuses = [];
    for (const t of ['a', 'b', 'c']) statuses.push(await app.hit(t));
    assert.deepEqual(statuses, [200, 200, 429]);
  } finally {
    app.close();
  }
  assert.throws(() => buildLimiter('x', opts(), { scope: 'brand' }), /unknown rate limit scope/);
});

test('two app servers share the per-tenant counts (shared store)', async () => {
  const rec = recordingStore();
  const one = await serve(buildLimiter('login', opts({ max: 2 }), { tenancyMode: () => 'multi', store: rec.store }));
  const two = await serve(buildLimiter('login', opts({ max: 2 }), { tenancyMode: () => 'multi', store: rec.store }));
  try {
    assert.deepEqual([await one.hit('a'), await two.hit('a'), await one.hit('a')], [200, 200, 429]);
    assert.equal(await two.hit('b'), 200);
  } finally {
    one.close();
    two.close();
  }
});
