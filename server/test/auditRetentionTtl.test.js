// Audit TTL alignment (M1 rehearsal F3): a database that predates AUDIT_RETENTION_DAYS keeps the 365-day TTL it was
// built with; alignAuditTtlIndexes (migration tenancy-015-audit-ttl-retention and boot) changes it with collMod.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { alignAuditTtlIndexes, auditRetentionDays, auditTtlSeconds } from '../src/config/auditRetention.js';

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_audit_ttl';
const DAY = 86400;
const quiet = { info() {}, warn() {} };

describe('auditRetentionDays', () => {
  it('matches the models: multi ≥ 1825 (default 1825), single default 365', () => {
    assert.equal(auditRetentionDays({ TENANCY_MODE: 'multi' }), 1825);
    assert.equal(auditRetentionDays({ TENANCY_MODE: 'multi', AUDIT_RETENTION_DAYS: '400' }), 1825);
    assert.equal(auditRetentionDays({ TENANCY_MODE: 'multi', AUDIT_RETENTION_DAYS: '3650' }), 3650);
    assert.equal(auditRetentionDays({}), 365);
    assert.equal(auditRetentionDays({ TENANCY_MODE: 'single', AUDIT_RETENTION_DAYS: '90' }), 90);
    assert.equal(auditTtlSeconds({}), 365 * DAY);
  });
});

describe('alignAuditTtlIndexes', () => {
  let db;
  before(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(TEST_MONGO_URI);
    await mongoose.connection.dropDatabase();
    db = mongoose.connection.db;
  });
  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    for (const c of ['auditlogs', 'adminactions']) await db.collection(c).drop().catch(() => {});
  });
  const ttl = async (c) => (await db.collection(c).listIndexes().toArray()).find((i) => i.name === 'createdAt_-1')?.expireAfterSeconds;
  const legacy = async (days = 365) => {
    for (const c of ['auditlogs', 'adminactions']) await db.collection(c).createIndex({ createdAt: -1 }, { expireAfterSeconds: days * DAY });
  };

  it('lengthens the legacy 365-day TTL to the multi-mode retention, then is idempotent', async () => {
    await legacy();
    const env = { TENANCY_MODE: 'multi', AUDIT_RETENTION_DAYS: '1825' };
    const r = await alignAuditTtlIndexes(db, { env, logger: quiet });
    assert.equal(r.collections.auditlogs.action, 'lengthened');
    assert.equal(await ttl('auditlogs'), 1825 * DAY);
    assert.equal(await ttl('adminactions'), 1825 * DAY);
    const again = await alignAuditTtlIndexes(db, { env, logger: quiet });
    assert.deepEqual(Object.values(again.collections).map((c) => c.action), ['unchanged', 'unchanged']);
  });

  it('single mode default (365) on a legacy 365-day index changes nothing', async () => {
    await legacy();
    const r = await alignAuditTtlIndexes(db, { env: {}, logger: quiet });
    assert.deepEqual(Object.values(r.collections).map((c) => c.action), ['unchanged', 'unchanged']);
  });

  it('never shortens from a default; shortens when AUDIT_RETENTION_DAYS says so', async () => {
    await legacy(730);
    const kept = await alignAuditTtlIndexes(db, { env: {}, logger: quiet });
    assert.equal(kept.collections.auditlogs.action, 'kept-longer');
    assert.equal(await ttl('auditlogs'), 730 * DAY);
    const cut = await alignAuditTtlIndexes(db, { env: { AUDIT_RETENTION_DAYS: '400' }, logger: quiet });
    assert.equal(cut.collections.auditlogs.action, 'shortened');
    assert.equal(await ttl('auditlogs'), 400 * DAY);
  });

  it('creates a missing TTL index on an existing collection and skips a missing collection', async () => {
    await db.createCollection('auditlogs');
    const r = await alignAuditTtlIndexes(db, { env: { TENANCY_MODE: 'multi' }, logger: quiet });
    assert.equal(r.collections.auditlogs.action, 'created');
    assert.equal(r.collections.adminactions.action, 'no-collection');
    assert.equal(await ttl('auditlogs'), 1825 * DAY);
  });
});
