/**
 * Repair of documents the G3 backfill left without a tenantId (`tenancy/restamp.js`,
 * `scripts/tenancy-restamp.mjs`): single mode only, idempotent, never touches a stamped row.
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import Tenant from '../src/models/Tenant.js';
import User from '../src/models/User.js';
import Transaction from '../src/models/Transaction.js';
import {
  restampTenantId, warnUnstampedUsers, resetUnstampedUserWarning, RESTAMP_MULTI_MODE,
} from '../src/tenancy/restamp.js';

const TEST_DB = 'mongodb://127.0.0.1:27017/vip90_test_tenancy_restamp';
const SCRIPT = fileURLToPath(new URL('../scripts/tenancy-restamp.mjs', import.meta.url));
const saved = { mode: process.env.TENANCY_MODE, enforcement: process.env.TENANCY_ENFORCEMENT };
let defaultTenant;
let otherTenant;

const restore = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };

before(async () => {
  process.env.TENANCY_MODE = 'single';
  process.env.TENANCY_ENFORCEMENT = 'off';
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  restore('TENANCY_MODE', saved.mode);
  restore('TENANCY_ENFORCEMENT', saved.enforcement);
});

beforeEach(async () => {
  process.env.TENANCY_MODE = 'single';
  await mongoose.connection.dropDatabase();
  defaultTenant = await Tenant.create({ key: 'default', name: 'Default', isDefault: true });
  otherTenant = await Tenant.create({ key: 'other', name: 'Other' });
  resetUnstampedUserWarning();
});

async function seed() {
  const raw = User.collection;
  await raw.insertMany([
    { username: 'missing_a', email: 'a@example.test' },
    { username: 'null_b', email: 'b@example.test', tenantId: null },
    { username: 'stamped_default', email: 'c@example.test', tenantId: defaultTenant._id },
    { username: 'stamped_other', email: 'd@example.test', tenantId: otherTenant._id },
  ]);
  await Transaction.collection.insertMany([{ type: 'deposit', amount: 1 }, { type: 'deposit', amount: 2, tenantId: otherTenant._id }]);
}

const userTenant = async username => String((await User.collection.findOne({ username })).tenantId);

test('dry run counts unstamped documents per collection and writes nothing', async () => {
  await seed();
  const report = await restampTenantId({ dryRun: true });
  assert.equal(report.dryRun, true);
  assert.deepEqual(report.collections.users, { unstamped: 2, stamped: 0 });
  assert.deepEqual(report.collections.transactions, { unstamped: 1, stamped: 0 });
  assert.equal(report.totalUnstamped, 3);
  assert.equal(report.totalStamped, 0);
  assert.equal(await User.collection.countDocuments({ $or: [{ tenantId: null }, { tenantId: { $exists: false } }] }), 2);
});

test('stamps the default tenant on unstamped rows only and is idempotent', async () => {
  await seed();
  const otherBefore = await User.collection.findOne({ username: 'stamped_other' });
  const first = await restampTenantId();
  assert.equal(first.tenantId, String(defaultTenant._id));
  assert.deepEqual(first.collections.users, { unstamped: 2, stamped: 2 });
  assert.deepEqual(first.collections.transactions, { unstamped: 1, stamped: 1 });
  assert.equal(await userTenant('missing_a'), String(defaultTenant._id));
  assert.equal(await userTenant('null_b'), String(defaultTenant._id));
  // A stamped row is never touched, including one of another tenant.
  assert.deepEqual(await User.collection.findOne({ username: 'stamped_other' }), otherBefore);
  assert.equal(await userTenant('stamped_default'), String(defaultTenant._id));
  assert.equal(await Transaction.collection.countDocuments({ tenantId: otherTenant._id }), 1);

  const second = await restampTenantId();
  assert.equal(second.totalUnstamped, 0);
  assert.equal(second.totalStamped, 0);
});

test('refuses in multi mode without writing', async () => {
  await seed();
  process.env.TENANCY_MODE = 'multi';
  await assert.rejects(restampTenantId(), err => err.code === RESTAMP_MULTI_MODE);
  await assert.rejects(restampTenantId({ dryRun: true }), err => err.code === RESTAMP_MULTI_MODE);
  assert.equal(await User.collection.countDocuments({ $or: [{ tenantId: null }, { tenantId: { $exists: false } }] }), 2);
});

test('refuses without a default tenant', async () => {
  await Tenant.deleteMany({});
  await assert.rejects(restampTenantId(), /default tenant/);
});

test('startup warning: single mode, unstamped users, logged once', async () => {
  await seed();
  const lines = [];
  const log = line => lines.push(line);
  assert.equal(await warnUnstampedUsers({ log }), 2);
  assert.equal(await warnUnstampedUsers({ log }), 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /2 user account\(s\) have no tenantId.*tenancy-restamp/);
});

test('startup warning: silent when every user is stamped or in multi mode', async () => {
  await User.collection.insertOne({ username: 'ok', email: 'ok@example.test', tenantId: defaultTenant._id });
  const lines = [];
  assert.equal(await warnUnstampedUsers({ log: line => lines.push(line) }), 0);
  await User.collection.insertOne({ username: 'bare', email: 'bare@example.test' });
  process.env.TENANCY_MODE = 'multi';
  assert.equal(await warnUnstampedUsers({ log: line => lines.push(line) }), 0);
  assert.deepEqual(lines, []);
});

test('CLI: --dry-run reports, a run stamps, multi mode exits 2', async () => {
  await seed();
  // The child inherits the test preload (NODE_OPTIONS), which redirects this local URI to the
  // test MongoDB; the database name already carries the checkout suffix.
  const target = `mongodb://127.0.0.1:27017/${mongoose.connection.db.databaseName}`;
  // Asynchronous on purpose: spawnSync blocks this process's event loop for the whole child run
  // (tens of seconds under the full suite's load), long enough for the driver to lose its
  // connection, after which the after() hook's dropDatabase times out and the file never exits.
  const run = (args, mode = 'single') => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, MONGODB_URI: target, TENANCY_MODE: mode, TENANCY_ENFORCEMENT: 'off' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const dry = await run(['--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /users\s+unstamped=2 stamped=0/);
  assert.match(dry.stdout, /dry run: 3 unstamped/);
  assert.equal(await User.collection.countDocuments({ tenantId: { $exists: false } }), 1);

  const multi = await run([], 'multi');
  assert.equal(multi.status, 2, multi.stdout + multi.stderr);
  assert.match(multi.stderr, /single mode only/);

  const real = await run([]);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /3 document\(s\) stamped/);
  const again = await run([]);
  assert.match(again.stdout, /0 document\(s\) stamped/);
});
