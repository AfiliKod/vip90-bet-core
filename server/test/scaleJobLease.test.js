/**
 * Leader leases (scale/jobLease.js) on the isolated test database: real lease documents on Mongo's clock, two
 * "processes" as two holder ids, a monotonic clock the test moves for the local deadline, hand-driven ticks.
 * Rows: one holder at a time; a crashed holder is taken over after the TTL with a higher epoch; a holder that
 * cannot renew stops before the lease can lapse; an epoch moved under the holder is fenced; a clean stop hands
 * over at once; a start that throws releases the lease; a scoped lease keeps its scope; the orphan check alerts
 * once per spell; settings.
 * Run: node --test server/test/scaleJobLease.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  createDbLease, createLeasedRunner, createLeaseOrphanCheck, leaseNamespaces, leaseSettings, LEASE_DEFAULTS, LEASE_LOST,
  registerLeaseNamespace,
} from '../src/scale/jobLease.js';
import { JobLease } from '../src/models/JobLease.js';

const DB_URI = 'mongodb://127.0.0.1:27017/vip90_test_scale_job_lease?replicaSet=rs0';
const quiet = { log() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function mono(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

/** The lease collection as one process sees it: `ok`, `fail` (rejects) or `hang` (never answers). */
function cuttable(real) {
  const ctl = { mode: 'ok' };
  const collection = new Proxy({}, {
    get(_, name) {
      const v = real[name];
      if (typeof v !== 'function') return v;
      return (...args) => {
        if (ctl.mode === 'fail') return Promise.reject(new Error('network down'));
        if (ctl.mode === 'hang') return new Promise(() => {});
        return v.apply(real, args);
      };
    },
  });
  return { collection, ctl };
}

describe('scale/jobLease', () => {
  before(async () => {
    await mongoose.connect(DB_URI);
    await mongoose.connection.dropDatabase();
  });
  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => { await JobLease.collection.deleteMany({}); });

  const lease = (processId, extra = {}) => createDbLease({
    key: 'platform:schedulers', collection: JobLease.collection, processId, ttlMs: 2000, marginMs: 500, ...extra,
  });

  it('one holder at a time; a crashed holder is taken over after the TTL with a higher epoch', async () => {
    const a = lease('A');
    const b = lease('B');
    assert.equal(await a.acquire(), true);
    assert.equal(await b.acquire(), false);
    assert.equal(b.status().leaseHolder, 'A', 'the standby knows who holds it');
    assert.equal(a.epoch, 1);
    await a.renew();
    assert.equal(await b.acquire(), false, 'a renewed lease stays');
    // A dies (no more renewals): B takes over once the TTL passed on Mongo's clock.
    await sleep(2100);
    assert.equal(await b.acquire(), true);
    assert.equal(b.epoch, 2);
    const doc = await JobLease.collection.findOne({ _id: 'platform:schedulers' });
    assert.equal(doc.holder, 'B');
  });

  it('a holder that cannot renew loses the lease locally before it can lapse in the database', async () => {
    const clock = mono();
    const cut = cuttable(JobLease.collection);
    const lost = [];
    const a = lease('A', { collection: cut.collection, monotonic: clock.now, onLost: (why) => lost.push(why) });
    assert.equal(await a.acquire(), true);
    cut.ctl.mode = 'fail';
    clock.advance(1000);
    await a.renew();
    assert.equal(a.held, true, 'one failed renewal is retried');
    clock.advance(500); // ttl - margin since the last good renewal
    await a.renew();
    assert.equal(a.held, false);
    assert.equal(lost.length, 1);
    assert.match(lost[0], /no successful renewal/);
    // The lease document is still live: nobody else could have taken it yet.
    assert.equal(await lease('B').acquire(), false);
  });

  it('a hanging lease call is bounded by ttl - margin', async () => {
    const cut = cuttable(JobLease.collection);
    cut.ctl.mode = 'hang';
    const a = lease('A', { collection: cut.collection });
    const t0 = Date.now();
    await assert.rejects(a.acquire(), /did not answer within 1500 ms/);
    assert.ok(Date.now() - t0 < 2500);
  });

  it('an epoch moved under the holder: fence refuses and the lease is lost', async () => {
    const a = lease('A');
    assert.equal(await a.acquire(), true);
    const epoch = a.epoch;
    await a.fence(epoch);
    await JobLease.collection.updateOne({ _id: 'platform:schedulers' }, { $set: { holder: 'X', expiresAt: new Date(Date.now() + 60_000) }, $inc: { epoch: 1 } });
    await assert.rejects(a.fence(epoch), (e) => e.code === LEASE_LOST);
    assert.equal(a.held, false);
    await assert.rejects(a.fence(epoch), (e) => e.code === LEASE_LOST, 'refused locally after the loss');
  });

  it('a custom lost-lease error and a scoped lease (tenant field in the filter and the document)', async () => {
    const tenantId = new mongoose.Types.ObjectId();
    const other = new mongoose.Types.ObjectId();
    const mk = (pid, tid) => createDbLease({
      key: 'job:set', collection: JobLease.collection, scope: { tenantId: tid }, processId: pid, ttlMs: 2000, marginMs: 500,
      lostError: (key, why) => Object.assign(new Error(why), { code: 'CUSTOM_LOST' }),
    });
    const a = mk('A', tenantId);
    assert.equal(await a.acquire(), true);
    const doc = await JobLease.collection.findOne({ _id: 'job:set' });
    assert.equal(String(doc.tenantId), String(tenantId), 'the upsert carries the scope');
    // Another tenant's filter never matches this document: no takeover across tenants.
    await assert.rejects(mk('B', other).acquire(), (e) => e.code === 11000);
    await assert.rejects(a.fence(99), (e) => e.code === 'CUSTOM_LOST');
  });

  it('release hands over at once', async () => {
    const a = lease('A');
    const b = lease('B');
    await a.acquire();
    assert.equal(await a.release(), true);
    assert.equal(await b.acquire(), true);
    assert.equal(b.epoch, 2);
  });

  it('runner: starts the work on acquisition, stops it on a loss and on stop(); a failed start releases', async () => {
    const events = [];
    const runA = createLeasedRunner({
      lease: lease('A'), renewMs: 100, logger: quiet, timer: false,
      onAcquire: ({ epoch }) => { events.push(`A start ${epoch}`); },
      onLose: (why) => { events.push(`A stop ${why}`); },
    });
    let failStart = true;
    const runB = createLeasedRunner({
      lease: lease('B'), renewMs: 100, logger: quiet, timer: false,
      onAcquire: () => { if (failStart) throw new Error('boom'); events.push('B start'); },
      onLose: (why) => { events.push(`B stop ${why}`); },
    });
    await runA.start();
    await runB.start();
    assert.equal(runA.isHolder(), true);
    assert.equal(runB.isHolder(), false);
    // The epoch moves under A (another process took it): the next tick stops A's work.
    await JobLease.collection.updateOne({ _id: 'platform:schedulers' }, { $set: { holder: 'X', expiresAt: new Date(Date.now() - 1) }, $inc: { epoch: 1 } });
    await runA.tick();
    assert.equal(runA.isHolder(), false);
    // B takes it, but its start throws: the lease is released again.
    await runB.tick();
    assert.equal(runB.isHolder(), false);
    assert.ok((await JobLease.collection.findOne({ _id: 'platform:schedulers' })).expiresAt.getTime() <= Date.now() + 50);
    failStart = false;
    await runB.tick();
    assert.equal(runB.isHolder(), true);
    await runB.stop();
    await runA.stop();
    assert.deepEqual(events, ['A start 1', 'A stop the lease was lost', 'B start', 'B stop stopping']);
    assert.equal(await lease('C').acquire(), true, 'stop() released the lease');
  });

  it('orphan check: one alert per orphaned spell, recovery clears it', async () => {
    const alerts = [];
    const check = createLeaseOrphanCheck({
      collection: JobLease.collection, prefix: 'platform:', orphanMs: 200, logger: quiet,
      alert: (...a) => { alerts.push(a); },
    });
    const a = lease('A');
    await a.acquire();
    await JobLease.collection.insertOne({ _id: 'other:job', holder: 'Z', epoch: 1, expiresAt: new Date(0) });
    assert.deepEqual(await check(), [], 'a live lease is not orphaned; other prefixes are not read');
    await a.release();
    await sleep(300);
    assert.deepEqual(await check(), ['platform:schedulers']);
    assert.deepEqual(await check(), ['platform:schedulers']);
    await sleep(10);
    assert.equal(alerts.length, 1);
    assert.deepEqual(alerts[0].slice(0, 2), ['CRITICAL', 'job_lease_orphaned']);
    await lease('B').acquire();
    assert.deepEqual(await check(), []);
  });

  it('orphan check over registered namespaces: a module lease is watched from the next check, others are not', async () => {
    const alerts = [];
    const check = createLeaseOrphanCheck({
      collection: JobLease.collection, prefixes: leaseNamespaces, orphanMs: 200, logger: quiet,
      alert: (...a) => { alerts.push(a); },
    });
    const old = new Date(Date.now() - 60_000);
    await JobLease.collection.insertMany([
      { _id: 'testmod:rounds:crash', holder: 'W1', epoch: 3, expiresAt: old },
      { _id: 'unregistered:job', holder: 'Z', epoch: 1, expiresAt: old },
    ]);
    assert.deepEqual(await check(), [], 'an unregistered namespace is not watched');
    assert.ok(leaseNamespaces().includes('platform:'));
    registerLeaseNamespace('testmod:rounds:');
    registerLeaseNamespace('testmod:rounds:');
    assert.equal(leaseNamespaces().filter((p) => p === 'testmod:rounds:').length, 1, 'registration is idempotent');
    assert.deepEqual(await check(), ['testmod:rounds:crash'], 'the module namespace is watched once registered');
    await sleep(10);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0][3].key, 'testmod:rounds:crash');
    assert.equal(alerts[0][3].lastHolder, 'W1');
    // Held again: the spell ends; an orphaned platform lease next to it is still reported.
    await JobLease.collection.updateOne({ _id: 'testmod:rounds:crash' }, { $set: { expiresAt: new Date(Date.now() + 60_000) } });
    await JobLease.collection.insertOne({ _id: 'platform:schedulers', holder: 'P', epoch: 1, expiresAt: old });
    assert.deepEqual(await check(), ['platform:schedulers']);
    // A fixed prefix list works as well; regex metacharacters in a prefix are literal.
    const fixed = createLeaseOrphanCheck({ collection: JobLease.collection, prefixes: ['unregistered:', 'a.b:'], orphanMs: 200, logger: quiet });
    assert.deepEqual(await fixed(), ['unregistered:job']);
    assert.throws(() => registerLeaseNamespace('Bad Prefix'), /Invalid lease namespace/);
    assert.throws(() => registerLeaseNamespace('no-colon'), /Invalid lease namespace/);
    assert.throws(() => createLeaseOrphanCheck({ collection: JobLease.collection }), /prefix/);
  });

  it('settings: defaults, env with a prefix, overrides, invalid combinations', () => {
    assert.deepEqual(leaseSettings({}), { ...LEASE_DEFAULTS, error: null });
    assert.deepEqual(
      leaseSettings({ JOB_LEASE_TTL_MS: '45000', JOB_LEASE_RENEW_MS: '3000', JOB_LEASE_MARGIN_MS: '15000' }),
      { ttlMs: 45_000, renewMs: 3000, marginMs: 15_000, error: null },
    );
    assert.equal(leaseSettings({ X_TTL_MS: '45000' }, {}, { prefix: 'X' }).ttlMs, 45_000);
    assert.equal(leaseSettings({ JOB_LEASE_TTL_MS: '45000' }, { ttlMs: 2000, renewMs: 100, marginMs: 500 }).ttlMs, 2000);
    const bad = leaseSettings({ JOB_LEASE_TTL_MS: '10000', JOB_LEASE_RENEW_MS: '9000' });
    assert.equal(bad.ttlMs, LEASE_DEFAULTS.ttlMs);
    assert.match(bad.error, /renew must be below ttl - margin/);
  });
});
