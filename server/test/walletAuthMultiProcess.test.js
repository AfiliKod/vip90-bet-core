/**
 * T9.1 F-8: wallet sign-in messages are kept in MongoDB, not in process memory. Two app
 * instances (separate processes) share one database: a message issued by one is accepted by
 * the other exactly once, a replay on either is refused, and an expired message is refused.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { ethers } from 'ethers';
import WalletAuthMessage from '../src/models/WalletAuthMessage.js';
import User from '../src/models/User.js';

const INSTANCE = fileURLToPath(new URL('./helpers/walletAuthInstance.mjs', import.meta.url));
// How long an instance may take to listen. Loading the whole app (with the add-ons installed) in two
// fresh processes while the rest of the suite runs took 60 s under load, past the former 30 s limit.
// The bound only covers a slow start: an instance that crashes fails at once (exit handler below),
// and one that never listens still fails, with its output and the elapsed time.
const START_TIMEOUT_MS = Number(process.env.WALLET_INSTANCE_START_TIMEOUT_MS) || 180_000;
const instances = [];
let a;
let b;

function startInstance(dbUri) {
  const child = spawn(process.execPath, [INSTANCE], {
    env: {
      ...process.env, WALLET_TEST_DB: dbUri, NODE_ENV: 'test', TENANCY_MODE: 'single', TENANCY_ENFORCEMENT: 'off',
      JWT_SECRET: 'f8-test-access-secret', JWT_REFRESH_SECRET: 'f8-test-refresh-secret', EMAIL_VERIFICATION_REQUIRED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  instances.push(child);
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => {
      reject(new Error(`instance did not listen within ${START_TIMEOUT_MS} ms\nstdout: ${out}\nstderr: ${stderr}`));
    }, START_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const match = out.match(/PORT (\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`instance exited (${code ?? signal}) after ${Date.now() - startedAt} ms before listening\nstdout: ${out}\nstderr: ${stderr}`));
    });
  });
}

const post = (base, path, body) => fetch(`${base}/api/auth/wallet${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

async function issue(base, address) {
  const res = await post(base, '/nonce', { address });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()).message;
}

before(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017/vip90_test_wallet_auth_f8');
  await mongoose.connection.dropDatabase();
  await WalletAuthMessage.init();
  const shared = `mongodb://127.0.0.1:27017/${mongoose.connection.db.databaseName}`;
  [a, b] = await Promise.all([startInstance(shared), startInstance(shared)]);
  // Both instances listen: the routes are mounted (createApp ran before listen). One request each
  // confirms they answer before the tests start.
  for (const base of [a, b]) assert.equal((await fetch(`${base}/api/health`)).ok, true, `${base} does not answer /api/health`);
}, { timeout: START_TIMEOUT_MS + 30_000 });

after(async () => {
  for (const child of instances) child.kill('SIGTERM');
  // An instance that ignores SIGTERM (still starting, or stuck) is killed rather than holding the run.
  await Promise.all(instances.map(child => (child.exitCode === null && child.signalCode === null
    ? new Promise((resolve) => {
      const force = setTimeout(() => child.kill('SIGKILL'), 10_000);
      child.once('exit', () => { clearTimeout(force); resolve(); });
    })
    : null)));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('the pending message store has a TTL index on expiresAt', async () => {
  const indexes = await WalletAuthMessage.collection.indexes();
  const ttl = indexes.find(index => index.key.expiresAt === 1);
  assert.equal(ttl?.expireAfterSeconds, 0);
});

test('a message issued by one instance is accepted once by the other; replays are refused on both', async () => {
  const wallet = ethers.Wallet.createRandom();
  const address = wallet.address.toLowerCase();
  const message = await issue(a, address);
  const signature = await wallet.signMessage(message);
  const login = await post(b, '/login', { address, signature, message });
  assert.equal(login.status, 200, await login.clone().text());
  assert.equal((await login.json()).user.walletAddress, address);
  for (const base of [a, b]) {
    const replay = await post(base, '/login', { address, signature, message });
    assert.equal(replay.status, 401);
  }
  assert.equal(await WalletAuthMessage.countDocuments({ address }), 0);
});

test('two instances racing with the same signed message: exactly one login succeeds', async () => {
  const wallet = ethers.Wallet.createRandom();
  const address = wallet.address.toLowerCase();
  const message = await issue(b, address);
  const signature = await wallet.signMessage(message);
  const statuses = (await Promise.all([a, b, a, b].map(base => post(base, '/login', { address, signature, message }))))
    .map(res => res.status).sort();
  assert.deepEqual(statuses, [200, 401, 401, 401]);
  assert.equal(await User.countDocuments({ walletAddress: address }), 1);
});

test('an expired message is refused by every instance', async () => {
  const wallet = ethers.Wallet.createRandom();
  const address = wallet.address.toLowerCase();
  const message = await issue(a, address);
  const signature = await wallet.signMessage(message);
  // Past its expiry but not yet removed by the TTL monitor.
  await WalletAuthMessage.updateOne({ address }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  for (const base of [a, b]) assert.equal((await post(base, '/login', { address, signature, message })).status, 401);
});

test('a newer message replaces the pending one of the same address', async () => {
  const wallet = ethers.Wallet.createRandom();
  const address = wallet.address.toLowerCase();
  const first = await issue(a, address);
  const second = await issue(b, address);
  assert.notEqual(first, second);
  assert.equal((await post(a, '/login', { address, signature: await wallet.signMessage(first), message: first })).status, 401);
  assert.equal((await post(a, '/login', { address, signature: await wallet.signMessage(second), message: second })).status, 200);
});
