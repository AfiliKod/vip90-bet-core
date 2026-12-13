import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Domain from '../src/models/Domain.js';
import Tenant from '../src/models/Tenant.js';
import { getDomainOrigins, invalidateDomainOrigins } from '../src/tenancy/corsDomains.js';

const TEST_MONGO = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_ip4_t6';

describe('Task 6: Dynamic CORS allowlist from Domain', () => {
  before(async () => {
    await mongoose.connect(TEST_MONGO);
    await Domain.deleteMany({});
    await Tenant.deleteMany({});
    const tenant = await Tenant.create({ name: 'T1', key: 't1' });
    await Domain.create({ host: 'operator-a.com', tenantId: tenant._id, isPrimary: true, verifiedAt: new Date() });
    await Domain.create({ host: 'localhost:5173', tenantId: tenant._id, verifiedAt: new Date() });
    await Domain.create({ host: 'pending-b.com', tenantId: tenant._id });
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('generates allowed origins including www apex expansion', async () => {
    invalidateDomainOrigins();
    const origins = await getDomainOrigins({ env: { TENANCY_MODE: 'multi' } });

    assert.ok(origins.has('https://operator-a.com'));
    assert.ok(origins.has('https://www.operator-a.com'));
    assert.ok(origins.has('http://localhost:5173'));
    assert.equal(origins.has('https://malicious-site.com'), false);
  });

  it('multi mode: an unverified domain never enters the credentialed CORS allowlist (G-11)', async () => {
    invalidateDomainOrigins();
    const origins = await getDomainOrigins({ env: { TENANCY_MODE: 'multi' } });
    assert.equal(origins.has('https://pending-b.com'), false);
    assert.equal(origins.has('https://www.pending-b.com'), false);
  });

  it('single mode keeps the historical CLIENT_URL allowlist and ignores Domain rows', async () => {
    invalidateDomainOrigins();
    const origins = await getDomainOrigins({
      env: {
        TENANCY_MODE: 'single',
        CLIENT_URL: 'https://app.example,https://www.shop.example',
        GAME_HOST_URL: 'https://games.example',
        RAILWAY_PUBLIC_DOMAIN: 'railway.example',
      },
    });

    assert.deepEqual([...origins].sort(), [
      'https://app.example',
      'https://games.example',
      'https://railway.example',
      'https://shop.example',
      'https://www.app.example',
      'https://www.shop.example',
    ].sort());
    assert.equal(origins.has('https://operator-a.com'), false);
    assert.equal(origins.has('http://localhost:5173'), false);
  });
  it('multi mode: the platform host (PLATFORM_HOST) is allowed, exactly as configured', async () => {
    invalidateDomainOrigins();
    const origins = await getDomainOrigins({ env: { TENANCY_MODE: 'multi', PLATFORM_HOST: 'platform.example.com' } });
    assert.ok(origins.has('https://platform.example.com'));
    assert.equal(origins.has('http://platform.example.com'), false);
    assert.equal(origins.has('https://www.platform.example.com'), false);
    invalidateDomainOrigins();
    const withScheme = await getDomainOrigins({ env: { TENANCY_MODE: 'multi', PLATFORM_HOST: 'https://Platform.Example.com:443' } });
    assert.ok(withScheme.has('https://platform.example.com'));
    invalidateDomainOrigins();
    const local = await getDomainOrigins({ env: { TENANCY_MODE: 'multi', PLATFORM_HOST: 'localhost:4000' } });
    assert.ok(local.has('http://localhost:4000'));
  });

  it('multi mode: no or an unusable PLATFORM_HOST adds nothing; single mode never adds it', async () => {
    invalidateDomainOrigins();
    const none = await getDomainOrigins({ env: { TENANCY_MODE: 'multi', PLATFORM_HOST: 'https://evil.example/path' } });
    assert.equal([...none].some((o) => o.includes('evil.example')), false);
    invalidateDomainOrigins();
    const single = await getDomainOrigins({ env: { TENANCY_MODE: 'single', PLATFORM_HOST: 'platform.example.com', CLIENT_URL: 'https://app.example.com' } });
    assert.equal(single.has('https://platform.example.com'), false);
  });
});
