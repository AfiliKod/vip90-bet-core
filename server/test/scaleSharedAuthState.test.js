/**
 * Auth state on the shared store across app servers: two stores on one fake Redis stand for two instances
 * (helpers/fakeRedis.js). OAuth state issued on one instance is consumed on the other, once, and only in the
 * tenant that issued it; a 2FA challenge is single use and its attempt limit counts every instance; the
 * token-version invalidation reaches the other instance's cache over pub/sub.
 * Run: node --test server/test/scaleSharedAuthState.test.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { fakeRedis } from './helpers/fakeRedis.js';
import { createRedisStore, setSharedStoreForTests } from '../src/scale/sharedStore.js';
import { runWithTenant } from '../src/tenancy/context.js';
import { setOAuthState, consumeOAuthState, getOAuthState } from '../src/services/socialAuth.js';
import {
  createChallengeToken, claimChallenge, markChallengeUsed, acquireChallenge, releaseChallenge,
} from '../src/services/twoFactorChallenge.js';

const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const tick = () => new Promise((r) => { setImmediate(r); });

/** Two instances on one Redis; `on(name)` makes that instance's store the process-wide one. */
function twoInstances() {
  const redis = fakeRedis();
  const stores = {
    a: createRedisStore({ client: redis, subscriber: redis.subscriber(), prefix: 'test:' }),
    b: createRedisStore({ client: redis, subscriber: redis.subscriber(), prefix: 'test:' }),
  };
  return { redis, on: (name) => setSharedStoreForTests(stores[name]) };
}

afterEach(() => setSharedStoreForTests(null));

test('OAuth state: issued on instance A, consumed once on instance B', async () => {
  const { on, redis } = twoInstances();
  on('a');
  const state = await runWithTenant(T1, () => setOAuthState('google', 'u1'));
  assert.ok([...redis.data.keys()].some((k) => k.startsWith('test:oauth:state:')), 'kept in Redis, not in the process');
  on('b');
  const entry = await runWithTenant(T1, () => consumeOAuthState(state));
  assert.equal(entry.provider, 'google');
  assert.equal(entry.userId, 'u1');
  on('a');
  assert.equal(await runWithTenant(T1, () => consumeOAuthState(state)), null, 'single use across instances');
});

test('OAuth state: a state issued for tenant T2 is refused on a T1 callback, and consumed', async () => {
  const { on } = twoInstances();
  on('a');
  const foreign = await runWithTenant(T2, () => setOAuthState('google'));
  on('b');
  assert.equal(await runWithTenant(T1, () => consumeOAuthState(foreign)), null);
  assert.equal(await runWithTenant(T2, () => getOAuthState(foreign)), null, 'the refused state cannot be replayed at T2');
  const own = await runWithTenant(T2, () => setOAuthState('telegram'));
  on('a');
  assert.equal((await runWithTenant(T2, () => consumeOAuthState(own)))?.provider, 'telegram');
});

test('2FA challenge: used on A is used on B; one verification at a time across instances', async () => {
  const { on } = twoInstances();
  const token = createChallengeToken({ _id: 'u1', tokenVersion: 0 }, 'pwd');
  on('a');
  const p = await claimChallenge(token);
  assert.equal(await acquireChallenge(p.jti), true);
  on('b');
  assert.equal(await acquireChallenge(p.jti), false, 'in flight on A');
  on('a');
  await releaseChallenge(p.jti);
  await markChallengeUsed(p.jti);
  on('b');
  await assert.rejects(claimChallenge(token), (e) => e.code === 'CHALLENGE_USED');
});

test('2FA challenge: the five-attempt limit counts the attempts on every instance', async () => {
  const { on } = twoInstances();
  const token = createChallengeToken({ _id: 'u2', tokenVersion: 0 }, 'pwd');
  for (let i = 0; i < 5; i += 1) {
    on(i % 2 ? 'b' : 'a');
    await claimChallenge(token);
  }
  on('b');
  await assert.rejects(claimChallenge(token), (e) => e.code === 'TOO_MANY_ATTEMPTS');
  on('a');
  await assert.rejects(claimChallenge(token), (e) => e.code === 'TOO_MANY_ATTEMPTS');
});

test('token version: an invalidation published on one instance reaches the other over pub/sub', async () => {
  const redis = fakeRedis();
  const store = createRedisStore({ client: redis, subscriber: redis.subscriber(), prefix: 'test:' });
  setSharedStoreForTests(store);
  const { invalidateTokenVersionCache, TOKEN_VERSION_INVALIDATE_CHANNEL } = await import('../src/middleware/auth.js');
  // Another instance listening on the same channel.
  const other = createRedisStore({ client: redis, subscriber: redis.subscriber(), prefix: 'test:' });
  const seen = [];
  await other.subscribe(TOKEN_VERSION_INVALIDATE_CHANNEL, (m) => seen.push(m));
  invalidateTokenVersionCache('507f1f77bcf86cd799439011');
  await tick();
  await tick();
  assert.deepEqual(seen, ['507f1f77bcf86cd799439011']);
  assert.deepEqual(redis.published.at(-1), [`test:${TOKEN_VERSION_INVALIDATE_CHANNEL}`, '507f1f77bcf86cd799439011']);
});
