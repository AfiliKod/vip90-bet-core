/**
 * The shared-state store (scale/sharedStore.js): the in-memory implementation every single-server install
 * uses, and the Redis implementation's logic against a small fake Redis (no server, no npm package).
 * Run: node --test server/test/scaleSharedStore.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeRedis } from './helpers/fakeRedis.js';
import {
  createMemoryStore, createRedisStore, createDeferredStore, createLocalChains, REDIS_SCRIPTS, sharedStoreKind,
  getSharedStore, setSharedStoreForTests,
} from '../src/scale/sharedStore.js';

const tick = () => new Promise((r) => setImmediate(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

// ── both implementations: the same contract ──────────────────────────────────

for (const [label, make] of [
  ['memory', (c) => createMemoryStore({ now: c.now })],
  ['redis (fake)', (c) => createRedisStore({ client: fakeRedis({ now: c.now }), prefix: 't:', now: c.now })],
]) {
  test(`${label}: set / get / del with TTL`, async () => {
    const c = clock();
    const s = make(c);
    assert.equal(await s.get('a'), null);
    assert.equal(await s.set('a', 'x', { ttlMs: 1000 }), true);
    assert.equal(await s.get('a'), 'x');
    c.advance(999);
    assert.equal(await s.get('a'), 'x');
    c.advance(1);
    assert.equal(await s.get('a'), null, 'expired at the TTL');
    await s.set('b', 42);
    assert.equal(await s.get('b'), '42', 'values are strings');
    await s.del('b');
    assert.equal(await s.get('b'), null);
  });

  test(`${label}: set nx only when absent`, async () => {
    const c = clock();
    const s = make(c);
    assert.equal(await s.set('k', '1', { nx: true, ttlMs: 100 }), true);
    assert.equal(await s.set('k', '2', { nx: true, ttlMs: 100 }), false);
    assert.equal(await s.get('k'), '1');
    c.advance(100);
    assert.equal(await s.set('k', '3', { nx: true }), true, 'free again once expired');
  });

  test(`${label}: take is single use, takeIf compares`, async () => {
    const c = clock();
    const s = make(c);
    await s.set('n', 'abc', { ttlMs: 1000 });
    assert.equal(await s.takeIf('n', 'wrong'), false);
    assert.equal(await s.get('n'), 'abc', 'a wrong value leaves it');
    assert.equal(await s.takeIf('n', 'abc'), true);
    assert.equal(await s.takeIf('n', 'abc'), false, 'only once');
    await s.set('m', 'v');
    assert.equal(await s.take('m'), 'v');
    assert.equal(await s.take('m'), null);
  });

  test(`${label}: incr is a fixed window from the first hit; decr never below 0`, async () => {
    const c = clock();
    const s = make(c);
    const first = await s.incr('rl', { ttlMs: 60_000 });
    assert.equal(first.count, 1);
    assert.equal(first.resetAt, c.now() + 60_000);
    c.advance(10_000);
    const second = await s.incr('rl', { ttlMs: 60_000 });
    assert.equal(second.count, 2);
    assert.equal(second.resetAt, first.resetAt, 'a later hit does not move the window');
    assert.equal(await s.decr('rl'), 1);
    assert.equal(await s.decr('rl'), 0);
    assert.equal(await s.decr('rl'), 0, 'never negative');
    assert.equal(await s.decr('missing'), 0);
    c.advance(50_000);
    assert.equal((await s.incr('rl', { ttlMs: 60_000 })).count, 1, 'a new window after the reset');
  });

  test(`${label}: withLock runs one holder at a time per name, a failure does not block the next`, async () => {
    const c = clock();
    const s = make(c);
    const order = [];
    let inside = 0;
    let maxInside = 0;
    const job = (id, ms, fail = false) => s.withLock('session:1', async () => {
      inside += 1; maxInside = Math.max(maxInside, inside);
      order.push(`start ${id}`);
      await sleep(ms);
      order.push(`end ${id}`);
      inside -= 1;
      if (fail) throw new Error(`boom ${id}`);
      return id;
    }, { ttlMs: 5_000, waitMs: 5_000 });
    const results = await Promise.allSettled([job(1, 15, true), job(2, 5), job(3, 1)]);
    assert.equal(maxInside, 1, 'never two holders');
    assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3'], 'FIFO in one process');
    assert.equal(results[0].status, 'rejected');
    assert.equal(results[1].value, 2);
    assert.equal(results[2].value, 3);
    // Another name is not blocked.
    assert.equal(await s.withLock('session:2', async () => 'free'), 'free');
  });
}

// ── memory only ───────────────────────────────────────────────────────────────

test('memory: publish reaches subscribers asynchronously; unsubscribe stops it', async () => {
  const s = createMemoryStore();
  const seen = [];
  const off = await s.subscribe('ch', (m) => seen.push(m));
  await s.publish('ch', 'u1');
  assert.deepEqual(seen, [], 'not delivered re-entrantly');
  await tick();
  assert.deepEqual(seen, ['u1']);
  await off();
  await s.publish('ch', 'u2');
  await tick();
  assert.deepEqual(seen, ['u1']);
});

test('memory: expired keys are swept so the map does not grow', async () => {
  const c = clock();
  const s = createMemoryStore({ now: c.now });
  for (let i = 0; i < 100; i++) await s.set(`k${i}`, 'v', { ttlMs: 1000 });
  assert.equal(s._size(), 100);
  c.advance(61_000);
  await s.set('fresh', 'v', { ttlMs: 1000 });
  assert.equal(s._size(), 1);
});

test('local chains drop a finished name', async () => {
  const chains = createLocalChains();
  await chains.run('a', async () => 1);
  await tick();
  assert.equal(chains.size, 0);
});

// ── redis only ────────────────────────────────────────────────────────────────

test('redis: keys carry the prefix', async () => {
  const c = clock();
  const client = fakeRedis({ now: c.now });
  const s = createRedisStore({ client, prefix: 'staging:' });
  await s.set('web3:nonce:0xabc', 'n1', { ttlMs: 1000 });
  assert.deepEqual([...client.data.keys()], ['staging:web3:nonce:0xabc']);
  await s.publish('auth:x', 'u1');
  assert.deepEqual(client.published, [['staging:auth:x', 'u1']]);
});

test('redis: two instances on one Redis share the lock; a busy lock times out with 503 LOCK_TIMEOUT', async () => {
  const client = fakeRedis({ now: Date.now });
  const a = createRedisStore({ client, prefix: 'p:' });
  const b = createRedisStore({ client, prefix: 'p:' });
  let release;
  const held = a.withLock('s1', () => new Promise((r) => { release = r; }), { ttlMs: 5_000, waitMs: 5_000 });
  await sleep(5);
  await assert.rejects(b.withLock('s1', async () => 'never', { ttlMs: 5_000, waitMs: 60 }), (e) => e.code === 'LOCK_TIMEOUT' && e.status === 503);
  const waiting = b.withLock('s1', async () => 'b ran', { ttlMs: 5_000, waitMs: 2_000 });
  await sleep(30);
  release('a done');
  assert.equal(await held, 'a done');
  assert.equal(await waiting, 'b ran', 'b gets the lock once a released it');
  assert.equal(client.data.has('p:lock:s1'), false, 'released after use');
});

test('redis: a holder releases only its own lock', async () => {
  const client = fakeRedis({ now: Date.now });
  const s = createRedisStore({ client, prefix: 'p:' });
  await s.withLock('x', async () => {
    // Someone else's lock took over (ours lapsed): the release below must leave it.
    client.data.set('p:lock:x', { value: 'other-token', expiresAt: null });
  }, { ttlMs: 5_000 });
  assert.equal(client.data.get('p:lock:x')?.value, 'other-token');
});

test('redis: subscribe needs a subscriber client', async () => {
  const s = createRedisStore({ client: fakeRedis({ now: Date.now }) });
  await assert.rejects(s.subscribe('c', () => {}), /subscriber/);
});

// ── process-wide store ────────────────────────────────────────────────────────

test('sharedStoreKind: redis only with a non-empty REDIS_URL', () => {
  assert.equal(sharedStoreKind({}), 'memory');
  assert.equal(sharedStoreKind({ REDIS_URL: '  ' }), 'memory');
  assert.equal(sharedStoreKind({ REDIS_URL: 'redis://127.0.0.1:6379' }), 'redis');
});

test('getSharedStore is memory without REDIS_URL and can be replaced in tests', async () => {
  const saved = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    setSharedStoreForTests(null);
    assert.equal(getSharedStore().kind, 'memory');
    assert.equal(getSharedStore(), getSharedStore(), 'one per process');
    const custom = createMemoryStore();
    setSharedStoreForTests(custom);
    assert.equal(getSharedStore(), custom);
  } finally {
    setSharedStoreForTests(null);
    if (saved !== undefined) process.env.REDIS_URL = saved;
  }
});

test('deferred store waits for the real one', async () => {
  let resolve;
  const real = createMemoryStore();
  const d = createDeferredStore(new Promise((r) => { resolve = r; }));
  const pending = d.set('k', 'v');
  resolve(real);
  assert.equal(await pending, true);
  assert.equal(await d.get('k'), 'v');
  assert.equal(await d.withLock('n', async () => 7), 7);
});
