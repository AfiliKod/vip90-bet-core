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
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`instance did not start: ${stderr}`)), 30_000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      const match = out.match(/PORT (\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`instance exited ${code}: ${stderr}`)); });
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
});

after(async () => {
  for (const child of instances) child.kill('SIGTERM');
  await Promise.all(instances.map(child => (child.exitCode === null ? new Promise(r => child.once('exit', r)) : null)));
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
