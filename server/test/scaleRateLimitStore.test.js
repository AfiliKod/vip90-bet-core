/**
 * The express-rate-limit store over the shared store (scale/rateLimitStore.js), on the in-memory store:
 * the counting contract express-rate-limit v7 relies on (increment / decrement / resetKey / get).
 * Run: node --test server/test/scaleRateLimitStore.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { SharedRateLimitStore } from '../src/scale/rateLimitStore.js';
import { createMemoryStore } from '../src/scale/sharedStore.js';
import { limiterStore } from '../src/middleware/rateLimit.js';

test('counts per key in a fixed window and reports the reset time', async () => {
  let t = 1_000_000;
  const shared = createMemoryStore({ now: () => t });
  const store = new SharedRateLimitStore({ name: 'login', store: () => shared });
  store.init({ windowMs: 15 * 60_000 });
  assert.equal(store.localKeys, false, 'counts are not local to this process');
  const a = await store.increment('1.2.3.4');
  assert.equal(a.totalHits, 1);
  assert.equal(a.resetTime.getTime(), t + 15 * 60_000);
  t += 1000;
  assert.equal((await store.increment('1.2.3.4')).totalHits, 2);
  assert.equal((await store.increment('5.6.7.8')).totalHits, 1, 'another key counts apart');
  assert.equal((await store.get('1.2.3.4')).totalHits, 2);
  await store.decrement('1.2.3.4');
  assert.equal((await store.get('1.2.3.4')).totalHits, 1);
  await store.resetKey('1.2.3.4');
  assert.equal(await store.get('1.2.3.4'), undefined);
  t += 15 * 60_000;
  assert.equal((await store.increment('5.6.7.8')).totalHits, 1, 'the window ended');
});

test('two limiters on one shared store keep their counts apart; two instances share one count', async () => {
  const shared = createMemoryStore();
  const login = new SharedRateLimitStore({ name: 'login', store: () => shared });
  const auth = new SharedRateLimitStore({ name: 'auth', store: () => shared });
  // A second app server: its own limiter object, the same shared store.
  const loginOnOtherInstance = new SharedRateLimitStore({ name: 'login', store: () => shared });
  for (const s of [login, auth, loginOnOtherInstance]) s.init({ windowMs: 60_000 });
  await login.increment('ip');
  await auth.increment('ip');
  assert.equal((await loginOnOtherInstance.increment('ip')).totalHits, 2, 'hits on both instances add up');
  assert.equal((await auth.get('ip')).totalHits, 1);
});

test('a store needs a name', () => {
  assert.throws(() => new SharedRateLimitStore({}), /name/);
});

test('limiterStore: the shared store only with REDIS_URL; one store per limiter', () => {
  assert.deepEqual(limiterStore('login', {}), {}, 'no REDIS_URL: express-rate-limit keeps its MemoryStore');
  const a = limiterStore('login', { REDIS_URL: 'redis://127.0.0.1:6379' });
  const b = limiterStore('login', { REDIS_URL: 'redis://127.0.0.1:6379' });
  assert.ok(a.store instanceof SharedRateLimitStore);
  assert.equal(a.passOnStoreError, true, 'a Redis outage lets requests through');
  assert.notEqual(a.store, b.store, 'express-rate-limit refuses a store shared by two limiters');
  assert.equal(a.store.prefix, 'rl:login:');
});

/** Two app servers: two express apps, each with its own limiter, counting in one shared store. */
test('express-rate-limit over the shared store: the limit holds across two instances', async () => {
  const shared = createMemoryStore();
  const servers = [];
  const urls = [];
  for (let i = 0; i < 2; i += 1) {
    const app = express();
    app.use(rateLimit({
      windowMs: 60_000, limit: 3, standardHeaders: true, legacyHeaders: false,
      store: new SharedRateLimitStore({ name: 'login', store: () => shared }), passOnStoreError: true,
    }));
    app.get('/', (req, res) => res.json({ ok: true }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    servers.push(server);
    urls.push(`http://127.0.0.1:${server.address().port}/`);
  }
  try {
    const statuses = [];
    for (const url of [urls[0], urls[1], urls[0], urls[1]]) statuses.push((await fetch(url)).status);
    assert.deepEqual(statuses, [200, 200, 200, 429], 'the 4th hit is refused whichever instance gets it');
  } finally {
    for (const s of servers) s.close();
  }
});
