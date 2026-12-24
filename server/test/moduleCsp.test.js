/**
 * Product-module CSP sources (`cspDirectives` manifest hook): a module adds Content-Security-Policy
 * sources for the tenants entitled to it, on top of CORE's base policy and the SEO analytics hosts.
 * CORE carries no module-specific origins; the module decides them per tenant (for example the
 * tenant's own chain RPC origin).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { assertCspDirectives, createExtensionRegistry, MODULE_CSP_DIRECTIVES } from '../src/extensions/registry.js';
import { buildCspDirectives, createModuleCsp, createSecurityHeaders, MODULE_PAGE_OPENER_POLICY } from '../src/seo/http.js';
import { createSeoStore } from '../src/seo/store.js';
import { SEO_DEFAULTS } from '../src/seo/schema.js';
import { errorHandler } from '../src/middleware/error.js';

const T1 = '100000000000000000000001';
const T2 = '100000000000000000000002';
const T3 = '100000000000000000000003';
const tenants = {
  [T1]: { _id: T1, key: 'one', entitlements: { modules: ['wallet-demo'] } },
  [T2]: { _id: T2, key: 'two', entitlements: { modules: [] } },
  [T3]: { _id: T3, key: 'three', entitlements: { modules: ['wallet-demo'] } },
};
// The module's per-tenant RPC origin, as a module would read it from the tenant's own deployment.
const RPC = { [T1]: 'https://rpc-one.example.net', [T3]: 'https://rpc-three.example.net' };

const demoModule = (calls = []) => ({
  key: 'wallet-demo',
  cspDirectives: (tenant) => {
    calls.push(String(tenant._id));
    return {
      connectSrc: ['https://auth.example.com', 'https://*.relay.example.org', RPC[String(tenant._id)]],
      imgSrc: ['blob:'],
    };
  },
});

function registryWith(...manifests) {
  const lookups = [];
  const r = createExtensionRegistry({ findTenant: async (id) => { lookups.push(String(id)); return tenants[String(id)]; } });
  for (const m of manifests) r.register(m);
  return { r, lookups };
}

const reqFor = (id) => ({ tenant: id ? { id } : null, path: '/' });

describe('cspDirectives manifest hook', () => {
  test('a non-function hook fails registration', () => {
    const { r } = registryWith();
    assert.throws(() => r.register({ key: 'bad', cspDirectives: { connectSrc: ['https://x.example'] } }), /Invalid cspDirectives/);
  });

  test('only entitled tenants get the module sources, each with its own RPC origin', async () => {
    const calls = [];
    const { r } = registryWith(demoModule(calls));
    const one = await r.cspDirectives(reqFor(T1));
    const three = await r.cspDirectives(reqFor(T3));
    assert.deepEqual(one.connectSrc, ['https://auth.example.com', 'https://*.relay.example.org', 'https://rpc-one.example.net']);
    assert.ok(three.connectSrc.includes('https://rpc-three.example.net'));
    assert.ok(!three.connectSrc.includes('https://rpc-one.example.net'));
    assert.deepEqual(one.imgSrc, ['blob:']);
    assert.deepEqual(await r.cspDirectives(reqFor(T2)), {});
    assert.deepEqual(await r.cspDirectives(reqFor(null)), {});
    assert.deepEqual(calls, [T1, T3]);
  });

  test('no module with the hook: no tenant lookup, nothing added', async () => {
    const { r, lookups } = registryWith({ key: 'other', productMode: () => null });
    assert.deepEqual(await r.cspDirectives(reqFor(T1)), {});
    assert.deepEqual(lookups, []);
  });

  test('a null answer adds nothing; several modules merge without duplicates', async () => {
    const { r } = registryWith(
      demoModule(),
      { key: 'quiet', cspDirectives: () => null },
      { key: 'zz-more', cspDirectives: async () => ({ connectSrc: ['https://auth.example.com', 'wss://ws.example.org'], workerSrc: ['blob:'] }) },
    );
    tenants[T1].entitlements.modules.push('quiet', 'zz-more');
    try {
      const d = await r.cspDirectives(reqFor(T1));
      assert.equal(d.connectSrc.filter((x) => x === 'https://auth.example.com').length, 1);
      assert.ok(d.connectSrc.includes('wss://ws.example.org'));
      assert.deepEqual(d.workerSrc, ['blob:']);
    } finally {
      tenants[T1].entitlements.modules = ['wallet-demo'];
    }
  });

  test('sources are plain schemes or origins; restricting directives stay CORE\'s', () => {
    assert.deepEqual(assertCspDirectives({ connectSrc: ['https://a.example', 'https://a.example', 'blob:'] }), { connectSrc: ['https://a.example', 'blob:'] });
    assert.ok(MODULE_CSP_DIRECTIVES.includes('connectSrc'));
    for (const bad of [
      { defaultSrc: ['https://a.example'] },
      { frameAncestors: ['https://a.example'] },
      { objectSrc: ['https://a.example'] },
      { scriptSrc: ["'unsafe-eval'"] },
      { connectSrc: ['*'] },
      { connectSrc: ['https://a.example; script-src *'] },
      { connectSrc: ['https://rpc.example.net/v2/secret-key'] },
      { connectSrc: ['https://rpc.example.net?key=secret'] },
      { connectSrc: ['https://user:pass@rpc.example.net'] },
      { connectSrc: 'https://a.example' },
      ['https://a.example'],
    ]) {
      assert.throws(() => assertCspDirectives(bad, 'demo'), /Invalid cspDirectives for extension demo/, JSON.stringify(bad));
    }
  });
});

describe('buildCspDirectives with module sources', () => {
  const seo = (o) => ({ ...SEO_DEFAULTS, ...o });

  test('module sources are added next to the base policy and the analytics hosts', () => {
    const d = buildCspDirectives(seo({ ga4Id: 'G-ABCD1234' }), { connectSrc: ['https://auth.example.com', "'self'"], imgSrc: ['blob:'] });
    assert.ok(d.connectSrc.includes('https://auth.example.com'));
    assert.ok(d.connectSrc.includes('https://www.google-analytics.com'));
    assert.ok(d.connectSrc.includes('wss:'));
    assert.equal(new Set(d.connectSrc).size, d.connectSrc.length);
    assert.ok(d.imgSrc.includes('blob:'));
    assert.deepEqual(buildCspDirectives(seo()), buildCspDirectives(seo(), {}));
  });

  test('a directive outside the base policy starts from its fallback', () => {
    const d = buildCspDirectives(null, { workerSrc: ['blob:'], mediaSrc: ['https://media.example.com'] });
    assert.deepEqual(d.workerSrc, ["'self'", "'unsafe-inline'", 'https://challenges.cloudflare.com', 'blob:']);
    assert.deepEqual(d.mediaSrc, ["'self'", 'https://media.example.com']);
  });
});

describe('createModuleCsp (prod)', () => {
  async function boot(registry, { isProd = true } = {}) {
    const store = createSeoStore({ load: async () => null, save: async () => {}, ttlMs: 0 });
    const app = express();
    app.use(createSecurityHeaders({ isProd, store }));
    app.use((req, res, next) => { req.tenant = req.get('x-test-tenant') ? { id: req.get('x-test-tenant') } : null; next(); });
    app.use(createModuleCsp({ isProd, store, moduleDirectives: (req) => registry.cspDirectives(req) }));
    app.get('*', (req, res) => res.send('ok'));
    app.use(errorHandler);
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  }
  const csp = async (base, path, tenant) => (await fetch(`${base}${path}`, { headers: tenant ? { 'x-test-tenant': tenant } : {} })).headers.get('content-security-policy');

  test('the entitled tenant\'s pages carry the module origins; other tenants and /api keep the base policy', async () => {
    const { r } = registryWith(demoModule());
    const b = await boot(r);
    try {
      const one = await csp(b.base, '/', T1);
      assert.match(one, /connect-src 'self' wss: https:\/\/auth\.example\.com https:\/\/\*\.relay\.example\.org https:\/\/rpc-one\.example\.net;/);
      assert.match(one, /img-src [^;]*blob:/);
      assert.match(one, /frame-ancestors 'self'/);
      const three = await csp(b.base, '/play', T3);
      assert.match(three, /rpc-three\.example\.net/);
      assert.doesNotMatch(three, /rpc-one/);
      const two = await csp(b.base, '/', T2);
      assert.match(two, /connect-src 'self' wss:;/);
      assert.doesNotMatch(two, /example\.(com|org|net)/);
      assert.doesNotMatch(await csp(b.base, '/api/x', T1), /example\.(com|org|net)/);
    } finally { b.server.close(); }
  });

  test('without a contributing module the policy is the one createSecurityHeaders set', async () => {
    const { r } = registryWith();
    const b = await boot(r);
    try {
      assert.match(await csp(b.base, '/', T1), /connect-src 'self' wss:;/);
    } finally { b.server.close(); }
  });

  test('an invalid module answer fails the request instead of widening the policy', async () => {
    const { r } = registryWith({ key: 'wallet-demo', cspDirectives: () => ({ connectSrc: ['*'] }) });
    const b = await boot(r);
    try {
      const res = await fetch(`${b.base}/`, { headers: { 'x-test-tenant': T1 } });
      assert.equal(res.status, 500);
    } finally { b.server.close(); }
  });

  // Wallet SDK popups (sign-in through the module's sources) need their opener: same-origin-allow-popups on
  // exactly the pages that carry module sources; same-origin everywhere else.
  test('COOP allows popups only on the entitled tenant\'s module pages', async () => {
    const { r } = registryWith(demoModule());
    const b = await boot(r);
    const coop = async (path, tenant) => (await fetch(`${b.base}${path}`, { headers: tenant ? { 'x-test-tenant': tenant } : {} }))
      .headers.get('cross-origin-opener-policy');
    try {
      assert.equal(MODULE_PAGE_OPENER_POLICY, 'same-origin-allow-popups');
      assert.equal(await coop('/', T1), 'same-origin-allow-popups');
      assert.equal(await coop('/play', T3), 'same-origin-allow-popups');
      assert.equal(await coop('/', T2), 'same-origin', 'tenant without the module');
      assert.equal(await coop('/', null), 'same-origin', 'no tenant (platform host)');
      assert.equal(await coop('/api/x', T1), 'same-origin', 'API responses');
    } finally { b.server.close(); }
  });

  test('COOP stays same-origin when only SEO analytics hosts extend the policy, or no module contributes', async () => {
    const store = createSeoStore({ load: async () => ({ ...SEO_DEFAULTS, ga4Id: 'G-ABCD1234' }), save: async () => {}, ttlMs: 0 });
    const app = express();
    app.use(createSecurityHeaders({ isProd: true, store, includeSeo: false }));
    app.use((req, res, next) => { req.tenant = { id: T1 }; next(); });
    app.use(createModuleCsp({ isProd: true, store, getTenancyMode: () => 'multi', moduleDirectives: (req) => registryWith().r.cspDirectives(req) }));
    app.get('*', (req, res) => res.send('ok'));
    const server = await new Promise((done) => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
      assert.match(res.headers.get('content-security-policy'), /google-analytics/);
      assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    } finally { server.close(); }
  });

  test('dev has no CSP, with or without modules', async () => {
    const { r } = registryWith(demoModule());
    const b = await boot(r, { isProd: false });
    try {
      assert.equal(await csp(b.base, '/', T1), null);
    } finally { b.server.close(); }
  });
});
