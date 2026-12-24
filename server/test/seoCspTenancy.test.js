/**
 * Multi-mode CSP tenant isolation for SEO analytics extras:
 * - Base security headers (`createSecurityHeaders`) run before `resolveTenantHost` and must NOT
 *   pull global or another tenant's SEO extras into CSP before the tenant is resolved.
 * - Tenant-specific SEO extras apply after `resolveTenantHost` inside `createModuleCsp`, so
 *   tenant A's analytics domains never leak to tenant B, unknown hosts, the platform host, or `/api`.
 */
const savedEnv = {};
for (const key of ['TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'PLATFORM_HOST', 'JWT_STAFF_SECRET', 'OPERATOR_SECRET_ENCRYPTION_KEY']) {
  savedEnv[key] = process.env[key];
}
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.PLATFORM_HOST = 'platform.csp.example.test';
process.env.JWT_STAFF_SECRET ||= 'test-staff-secret-csp';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'a'.repeat(64);

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import mongoose from 'mongoose';

const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { runWithTenant } = await import('../src/tenancy/context.js');
const { resolveTenantHost, clearDomainHostCache } = await import('../src/middleware/tenantHost.js');
const { seoStore, SEO_DB_KEY } = await import('../src/seo/store.js');
const { createSecurityHeaders, createModuleCsp } = await import('../src/seo/http.js');

const TEST_URI = process.env.TEST_MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vip90_test_seo_csp_tenancy';

function dbUri(base, name) {
  const m = base.match(/^(mongodb(?:\+srv)?:\/\/[^/]+\/)([^?]*)(\?.*)?$/);
  if (!m) return base;
  return `${m[1]}${name}${m[3] || ''}`;
}

function getHeader(port, host, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, csp: res.headers['content-security-policy'] || null }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('multi-mode security headers & per-tenant SEO CSP', () => {
  const HOST_A = 'tenant-a.csp.example.test';
  const HOST_B = 'tenant-b.csp.example.test';
  const HOST_PLATFORM = 'platform.csp.example.test';
  const HOST_UNKNOWN = 'unknown.csp.example.test';
  let tenantA;
  let tenantB;
  let server;
  let port;
  let moduleDirectivesFn;

  before(async () => {
    await mongoose.connect(dbUri(TEST_URI, 'vip90_test_seo_csp_tenancy'));
    await mongoose.connection.dropDatabase();

    tenantA = await Tenant.create({ key: 'csp-tenant-a', name: 'CSP Tenant A', status: 'active' });
    tenantB = await Tenant.create({ key: 'csp-tenant-b', name: 'CSP Tenant B', status: 'active' });
    await Domain.create({ host: HOST_A, tenantId: tenantA._id, isPrimary: true, purpose: 'player', verifiedAt: new Date() });
    await Domain.create({ host: HOST_B, tenantId: tenantB._id, isPrimary: true, purpose: 'player', verifiedAt: new Date() });
    clearDomainHostCache();

    const app = express();
    app.use(createSecurityHeaders({ isProd: true }));
    app.use(resolveTenantHost());
    app.use(createModuleCsp({ isProd: true, moduleDirectives: (req) => moduleDirectivesFn(req) }));
    app.get('*', (req, res) => res.send('ok'));

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    seoStore.invalidate();
    clearDomainHostCache();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(async () => {
    moduleDirectivesFn = async () => ({});
    await Setting.collection.deleteMany({});
    seoStore.invalidate();
  });

  it('applies tenant A analytics CSP only to tenant A, never leaking to tenant B (even without module directives)', async () => {
    const adminId = new mongoose.Types.ObjectId();
    await runWithTenant(tenantA._id, () => seoStore.update({ ga4Id: 'G-TENANTA1', pixelId: '111111111' }, adminId));
    await runWithTenant(tenantB._id, () => seoStore.update({ gtmId: 'GTM-TENANTB' }, adminId));

    const resA = await getHeader(port, HOST_A, '/');
    assert.equal(resA.status, 200);
    assert.match(resA.csp, /googletagmanager\.com/);
    assert.match(resA.csp, /google-analytics\.com/);
    assert.match(resA.csp, /connect\.facebook\.net/);
    assert.match(resA.csp, /www\.facebook\.com/);

    const resB = await getHeader(port, HOST_B, '/');
    assert.equal(resB.status, 200);
    assert.match(resB.csp, /googletagmanager\.com/);
    assert.doesNotMatch(resB.csp, /google-analytics\.com/);
    assert.doesNotMatch(resB.csp, /facebook/);

    // API routes never include analytics domains even for tenant A
    const apiA = await getHeader(port, HOST_A, '/api/ping');
    assert.equal(apiA.status, 200);
    assert.doesNotMatch(apiA.csp, /googletagmanager|google-analytics|facebook/);
  });

  it('does not leak tenant A or global/platform SEO extras to an unconfigured tenant B, unknown host, or platform host', async () => {
    const adminId = new mongoose.Types.ObjectId();
    // Global/platform row in DB + tenant A has GA4; tenant B has no SEO config of its own
    await Setting.collection.insertOne({
      key: SEO_DB_KEY,
      scope: 'platform',
      tenantId: null,
      brandId: null,
      value: JSON.stringify({ pixelId: '999999999' }),
    });
    await runWithTenant(tenantA._id, () => seoStore.update({ ga4Id: 'G-TENANTA1' }, adminId));
    // Tenant B has NO SEO config row in DB at all.

    // Base security headers on unknown host (404 before createModuleCsp) must NOT include platform/global pixelId
    const unknown = await getHeader(port, HOST_UNKNOWN, '/');
    assert.equal(unknown.status, 404);
    assert.doesNotMatch(unknown.csp, /facebook|googletagmanager|google-analytics/);

    // Platform host (req.tenant === null) must NOT include platform/global pixelId or tenant A's GA4
    const platform = await getHeader(port, HOST_PLATFORM, '/console/');
    assert.equal(platform.status, 200);
    assert.doesNotMatch(platform.csp, /facebook|googletagmanager|google-analytics/);

    // Tenant A gets its own GA4 only
    const resA = await getHeader(port, HOST_A, '/');
    assert.equal(resA.status, 200);
    assert.match(resA.csp, /google-analytics\.com/);
    assert.doesNotMatch(resA.csp, /facebook/);

    // Tenant B gets base CSP only — neither Tenant A's GA4 nor platform pixelId
    const resB = await getHeader(port, HOST_B, '/');
    assert.equal(resB.status, 200);
    assert.doesNotMatch(resB.csp, /facebook|googletagmanager|google-analytics/);
  });

  it('combines tenant SEO extras with module CSP directives per tenant without cross-tenant bleed', async () => {
    const adminId = new mongoose.Types.ObjectId();
    await runWithTenant(tenantA._id, () => seoStore.update({ ga4Id: 'G-TENANTA1' }, adminId));
    await runWithTenant(tenantB._id, () => seoStore.update({ pixelId: '222222222' }, adminId));
    moduleDirectivesFn = async (req) => (
      req.tenant?.id === String(tenantA._id)
        ? { connectSrc: ['https://rpc-a.example.net'] }
        : {}
    );

    const resA = await getHeader(port, HOST_A, '/');
    assert.match(resA.csp, /google-analytics\.com/);
    assert.match(resA.csp, /rpc-a\.example\.net/);
    assert.doesNotMatch(resA.csp, /facebook/);

    const resB = await getHeader(port, HOST_B, '/');
    assert.match(resB.csp, /connect\.facebook\.net/);
    assert.doesNotMatch(resB.csp, /google-analytics\.com/);
    assert.doesNotMatch(resB.csp, /rpc-a\.example\.net/);
  });
});
