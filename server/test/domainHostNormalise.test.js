// Domain.host is a bare host name (M1 rehearsal F2): tenant resolution matches req.hostname, which has no port.
// Writers refuse a port with 400 DOMAIN_HOST_PORT and normalise scheme / path / case; migration
// tenancy-013-domain-host-normalise rewrites existing rows and reports conflicts.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Tenant from '../src/models/Tenant.js';
import Domain from '../src/models/Domain.js';
import { normaliseDomainHost, splitDomainHost } from '../src/tenancy/domainHost.js';
import { provisionTenant } from '../src/platform/services/provisioningService.js';
import { runPlatformBootstrap } from '../src/platform/bootstrap.js';
import { normaliseDomainHosts } from '../migrations/0020_tenancy_domain_host_normalise.js';
import { resolveTenantByHost, clearDomainHostCache } from '../src/middleware/tenantHost.js';

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_domain_host_normalise';
const quiet = { info() {}, warn() {} };

describe('normaliseDomainHost', () => {
  it('normalises case, spaces, scheme, path and a trailing dot', () => {
    assert.equal(normaliseDomainHost(' Shop.Example.COM '), 'shop.example.com');
    assert.equal(normaliseDomainHost('https://Shop.Example.com/path?q=1'), 'shop.example.com');
    assert.equal(normaliseDomainHost('shop.example.com/'), 'shop.example.com');
    assert.equal(normaliseDomainHost('shop.example.com.'), 'shop.example.com');
    assert.equal(normaliseDomainHost('https://shop.example.com:443/'), 'shop.example.com', 'a default port is no port');
    assert.equal(normaliseDomainHost('127.0.0.1'), '127.0.0.1');
  });
  it('refuses a port with 400 DOMAIN_HOST_PORT naming the bare host', () => {
    for (const input of ['127.0.0.1:3302', 'Shop.Example.com:8443', 'http://localhost:5173/', 'localhost:80']) {
      assert.throws(() => normaliseDomainHost(input), (e) => e.status === 400 && e.code === 'DOMAIN_HOST_PORT', input);
    }
    const err = (() => { try { normaliseDomainHost('Shop.Example.com:8443'); } catch (e) { return e; } return null; })();
    assert.equal(err.code, 'DOMAIN_HOST_PORT');
    assert.match(err.message, /store "shop\.example\.com"/);
  });
  it('refuses what is not a host name with 400 DOMAIN_HOST_INVALID', () => {
    for (const input of ['', '   ', 'a b.example', '-x.example', 'x..example', '[::1]', 'x_y.example', null]) {
      assert.throws(() => normaliseDomainHost(input), (e) => e.status === 400 && e.code === 'DOMAIN_HOST_INVALID', String(input));
    }
  });
  it('splitDomainHost reports the port without judging it', () => {
    assert.deepEqual(splitDomainHost('Shop.Example:8443'), { host: 'shop.example', port: '8443' });
    assert.deepEqual(splitDomainHost('https://shop.example:8443/x'), { host: 'shop.example', port: '8443' });
    assert.deepEqual(splitDomainHost('shop.example'), { host: 'shop.example', port: null });
  });
});

describe('Domain host writers and migration', () => {
  before(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(TEST_MONGO_URI);
    await mongoose.connection.dropDatabase();
    await Tenant.init(); await Domain.init();
    await runPlatformBootstrap({ env: { TENANCY_MODE: 'multi', TENANCY_ENFORCEMENT: 'enforce' } });
  });
  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => { await Domain.deleteMany({}); clearDomainHostCache(); });

  it('provisioning refuses a domain with a port before writing anything', async () => {
    const tenants = await Tenant.countDocuments();
    await assert.rejects(provisionTenant({ key: 'portco', name: 'Port Co', domain: 'portco.example.com:8443' }),
      (e) => e.status === 400 && e.code === 'DOMAIN_HOST_PORT');
    assert.equal(await Tenant.countDocuments(), tenants, 'no tenant created');
    assert.equal(await Domain.countDocuments({}), 0, 'no domain created');
  });

  it('provisioning stores a URL-like domain as its bare host', async () => {
    await provisionTenant({ key: 'urlco', name: 'Url Co', domain: 'HTTPS://Urlco.Example.com/welcome' });
    const d = await Domain.findOne({}).lean();
    assert.equal(d.host, 'urlco.example.com');
  });

  it('migration rewrites hosts with a port so the tenant resolves, and reports conflicts', async () => {
    const [a, b] = await Tenant.create([{ key: 'mig-a', name: 'A' }, { key: 'mig-b', name: 'B' }]);
    const coll = mongoose.connection.db.collection('domains');
    const now = new Date();
    // Raw inserts: rows written before the schema refused a port.
    await coll.insertMany([
      { host: '127.0.0.1:3302', tenantId: a._id, verifiedAt: now, isPrimary: true, purpose: 'player' },
      { host: 'Upper.Example.com', tenantId: a._id, verifiedAt: now, purpose: 'player' },
      { host: 'taken.example.com', tenantId: b._id, verifiedAt: now, purpose: 'player' },
      { host: 'taken.example.com:8080', tenantId: a._id, verifiedAt: now, purpose: 'player' },
      { host: 'fine.example.com', tenantId: b._id, verifiedAt: now, purpose: 'player' },
    ]);
    assert.equal(await resolveTenantByHost('127.0.0.1'), null, 'a host with a port never resolves');
    clearDomainHostCache();

    const r = await normaliseDomainHosts({ db: mongoose.connection.db, logger: quiet });
    assert.equal(r.normalised, 2);
    assert.deepEqual(r.conflicts.map((c) => [c.host, c.target, c.reason, c.sameTenant]), [['taken.example.com:8080', 'taken.example.com', 'host-taken', false]]);
    const hosts = (await coll.find({}).sort({ host: 1 }).toArray()).map((d) => d.host);
    assert.deepEqual(hosts, ['127.0.0.1', 'fine.example.com', 'taken.example.com', 'taken.example.com:8080', 'upper.example.com']);
    const resolved = await resolveTenantByHost('127.0.0.1');
    assert.equal(String(resolved?.id), String(a._id), 'the rewritten row resolves its tenant');

    const again = await normaliseDomainHosts({ db: mongoose.connection.db, logger: quiet });
    assert.equal(again.normalised, 0, 'idempotent');
    assert.equal(again.conflicts.length, 1, 'the conflict stays reported until resolved by hand');
  });
});
