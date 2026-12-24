/**
 * Product modules' shutdown hooks (scale/shutdownHooks.js): CORE's graceful shutdown runs them once, all at
 * once, bounded by one deadline. Rows: a hook that releases a module lease lets another process take it at once
 * (no TTL wait, on the isolated test database); a hanging hook does not hold shutdown past the timeout and the
 * other hooks still finish; a throwing hook is reported; hooks run once; unregistering; the timeout setting.
 * Run: node --test server/test/scaleShutdownHooks.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { readFileSync } from 'node:fs';
import { createDbLease } from '../src/scale/jobLease.js';
import {
  createShutdownHooks, shutdownHookTimeoutMs, DEFAULT_SHUTDOWN_HOOK_TIMEOUT_MS, registerShutdownHook, runShutdownHooks,
} from '../src/scale/shutdownHooks.js';
import { JobLease } from '../src/models/JobLease.js';

const DB_URI = 'mongodb://127.0.0.1:27017/vip90_test_scale_shutdown_hooks?replicaSet=rs0';
const quiet = { log() {}, warn() {}, error() {} };

describe('scale/shutdownHooks', () => {
  before(async () => {
    await mongoose.connect(DB_URI);
    await mongoose.connection.dropDatabase();
  });
  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => { await JobLease.collection.deleteMany({}); });

  const lease = (processId) => createDbLease({
    key: 'testmod:rounds:crash', collection: JobLease.collection, processId, ttlMs: 30_000, marginMs: 10_000,
  });

  it('shutdown releases a module lease: the standby takes it at once instead of after the TTL', async () => {
    const hooks = createShutdownHooks();
    const a = lease('A');
    const b = lease('B');
    assert.equal(await a.acquire(), true);
    assert.equal(await b.acquire(), false, 'held by A for the 30 s TTL');
    hooks.register('testmod:rounds:crash', () => a.release());
    const r = await hooks.run({ logger: quiet });
    assert.deepEqual(r, { done: ['testmod:rounds:crash'], failed: [], timedOut: [] });
    assert.equal(a.held, false);
    assert.equal(await b.acquire(), true, 'taken over without waiting for the TTL');
    assert.equal(b.epoch, 2);
  });

  it('a hanging hook does not block shutdown past the timeout; the other hooks still finish', async () => {
    const hooks = createShutdownHooks();
    const a = lease('A');
    await a.acquire();
    const warned = [];
    hooks.register('hangs', () => new Promise(() => {}));
    hooks.register('releases', () => a.release());
    const started = performance.now();
    const r = await hooks.run({ timeoutMs: 200, logger: { ...quiet, warn: (m) => warned.push(m) } });
    const took = performance.now() - started;
    assert.ok(took < 1000, `run took ${Math.round(took)} ms`);
    assert.ok(took >= 190, 'it waited for the deadline');
    assert.deepEqual(r, { done: ['releases'], failed: [], timedOut: ['hangs'] });
    assert.match(warned[0], /hangs did not finish within 200 ms/);
    assert.equal(await lease('B').acquire(), true, 'the lease was released despite the hanging hook');
  });

  it('a throwing hook is reported and does not stop the others; hooks run once; unregistering', async () => {
    const hooks = createShutdownHooks();
    const calls = [];
    hooks.register('throws', () => { throw new Error('boom'); });
    hooks.register('ok', async () => { calls.push('ok'); });
    const gone = hooks.register('gone', () => { calls.push('gone'); });
    gone();
    assert.equal(hooks.size(), 2);
    const errors = [];
    const r = await hooks.run({ logger: { ...quiet, error: (m) => errors.push(m) } });
    assert.deepEqual(r, { done: ['ok'], failed: ['throws'], timedOut: [] });
    assert.match(errors[0], /throws failed: boom/);
    assert.deepEqual(calls, ['ok']);
    assert.deepEqual(await hooks.run({ logger: quiet }), { done: [], failed: [], timedOut: [] }, 'a second shutdown runs nothing again');
    assert.throws(() => hooks.register('', () => {}), /requires a name/);
    assert.throws(() => hooks.register('x', null), /requires a function/);
  });

  it('the process-wide registry and the timeout setting', async () => {
    let ran = false;
    registerShutdownHook('process-wide', () => { ran = true; });
    const r = await runShutdownHooks({ timeoutMs: 100, logger: quiet });
    assert.deepEqual(r.done, ['process-wide']);
    assert.equal(ran, true);
    assert.equal(shutdownHookTimeoutMs({}), DEFAULT_SHUTDOWN_HOOK_TIMEOUT_MS);
    assert.equal(shutdownHookTimeoutMs({ SHUTDOWN_HOOK_TIMEOUT_MS: '2500' }), 2500);
    for (const bad of ['0', '-1', 'x', '1.5', '600000']) {
      assert.equal(shutdownHookTimeoutMs({ SHUTDOWN_HOOK_TIMEOUT_MS: bad }), DEFAULT_SHUTDOWN_HOOK_TIMEOUT_MS, bad);
    }
  });

  it('server.js wires both: the shutdown runs the hooks before the database closes; the orphan monitor reads the namespaces', () => {
    const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('async function shutdown('), src.indexOf("process.on('SIGTERM'"));
    const hooksAt = body.indexOf('await runShutdownHooks()');
    assert.ok(hooksAt > 0, 'shutdown() runs the hooks');
    assert.ok(hooksAt < body.indexOf('await extensions.stopJobs()'), 'before the module jobs (which may throw) stop');
    assert.ok(hooksAt < body.indexOf('await mongoose.disconnect()'), 'before the database connection closes');
    assert.match(src, /createLeaseOrphanCheck\(\{ collection: JobLease\.collection, prefixes: leaseNamespaces,/);
  });
});
