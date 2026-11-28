import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertTestDatabaseUri, readTestDatabaseEnvironment,
  rewriteTestDatabaseUri, testDatabaseUriWithOptions,
} from '../../scripts/lib/testDbGuard.mjs';

const uri = (host = 'localhost:27017', db = 'suite_test', query = '') => `mongodb://${host}/${db}${query}`;

for (const host of ['localhost', 'localhost:27017', '127.0.0.1:27017', '[::1]:27017', 'localhost:27100', '127.0.0.1:27199']) {
  test(`allows loopback endpoint ${host}`, () => assert.doesNotThrow(() => assertTestDatabaseUri(uri(host))));
}

test('allows rs0, isolated replica sets and case-insensitive test names', () => {
  for (const name of ['rs0', 'rs-test-27100']) {
    assertTestDatabaseUri(uri('localhost:27017', 'SUITE_TEST', `?replicaSet=${name}`));
  }
  for (const name of ['core_ip9f_provider_fee_api', 'core_ip9f_provider_fee_schedules']) {
    assertTestDatabaseUri(uri('localhost:27017', name));
    assertTestDatabaseUri(uri('localhost:27017', `${name}_wabcdef`));
    assertTestDatabaseUri(uri('localhost:27017', `${name}_custom`), { TEST_DB_SUFFIX: '_custom' });
    assert.throws(() => assertTestDatabaseUri(uri('localhost:27017', `${name}_backup`)), /database name/);
  }
});

test('refuses every non-loopback seed unless the exact CI hostname is explicit', () => {
  for (const host of ['db.example:27017', '127.0.0.2:27017', 'localhost.example:27017', 'localhost:27017,db.example:27017']) {
    assert.throws(() => assertTestDatabaseUri(uri(host)), /host must be loopback/);
  }
  assert.throws(() => assertTestDatabaseUri(uri('mongo:27017'), { CI: 'true' }), /host/);
  assert.throws(() => assertTestDatabaseUri(uri('mongo:27017'), { TEST_MONGO_CI_HOST: 'mongo' }), /host/);
  const ci = { CI: 'true', TEST_MONGO_CI_HOST: 'mongo' };
  assertTestDatabaseUri(uri('mongo:27017'), ci);
  assertTestDatabaseUri(uri('localhost:27017', 'vip90_test_ci', '?replicaSet=rs0'), { CI: 'true' });
  assert.throws(() => assertTestDatabaseUri(uri('other:27017'), ci), /host/);
  assert.throws(() => assertTestDatabaseUri(uri('mongo:28000'), ci), /port/);
});

test('refuses ports outside the default and isolated ranges, including additional seeds', () => {
  for (const port of [1, 27016, 27018, 27099, 27200, 65536]) {
    assert.throws(() => assertTestDatabaseUri(uri(`localhost:${port}`)), /port/);
  }
  assert.throws(() => assertTestDatabaseUri(uri('localhost:27017,localhost:28000')), /port/);
});

test('refuses missing, deployment and near-miss legacy database names', () => {
  for (const db of ['', 'admin', 'betzone', 'vip90', 'core_ip9f_provider_fee', 'core_ip9f_provider_fee_api_backup']) {
    assert.throws(() => assertTestDatabaseUri(uri('localhost:27017', db)), /database name/);
  }
  assert.throws(() => assertTestDatabaseUri('mongodb+srv://db.example/suite_test'), /URI/);
  assert.throws(() => assertTestDatabaseUri(undefined), /URI/);
});

test('refuses NODE_ENV=production even on a valid local test database', () => {
  assert.throws(() => assertTestDatabaseUri(uri(), { NODE_ENV: 'production' }), /NODE_ENV.*production/);
  assertTestDatabaseUri(uri(), { NODE_ENV: 'test' });
});

test('refuses unapproved or empty replica sets, including duplicate/case variant params', () => {
  for (const query of ['?replicaSet=production', '?replicaSet=', '?replicaSet=rs-test-', '?replicaSet=rs0&replicaSet=other', '?REPLICASET=other']) {
    assert.throws(() => assertTestDatabaseUri(uri('localhost:27017', 'suite_test', query)), /replicaSet/);
  }
});

test('protects both server/.env keys after normalisation without loading them into the process', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-db-guard-'));
  try {
    const path = join(dir, '.env');
    writeFileSync(path, 'MONGODB_URI="mongodb://localhost/suite_test?replicaSet=rs0&retryWrites=true"\nMONGO_URI=mongodb://127.0.0.1:27100/another_test\n');
    const env = readTestDatabaseEnvironment({ NODE_ENV: 'test' }, path);
    for (const candidate of [
      'mongodb://LOCALHOST:27017/suite_%74est?retryWrites=true&replicaSet=rs0',
      'mongodb://user:password@127.0.0.1:27017/suite_test?retryWrites=true&replicaSet=rs0',
      'mongodb://[::1]:27100/another_test',
    ]) {
      assert.throws(() => assertTestDatabaseUri(candidate, env), /server\/\.env/);
    }
    assert.equal(env.MONGODB_URI, undefined);
    assertTestDatabaseUri(uri('localhost:27017', 'different_test'), env);
    assert.deepEqual(readTestDatabaseEnvironment({}, join(dir, 'missing')).serverDatabaseUris, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('rewrites only local 27017 endpoints and replaces replicaSet while retaining the database and options', () => {
  const target = 'mongodb://127.0.0.1:27142/?replicaSet=rs-test-27142';
  for (const host of ['localhost:27017', '127.0.0.1:27017']) {
    assert.equal(rewriteTestDatabaseUri(uri(host, 'suite_test', '?replicaSet=rs0&retryWrites=true'), target),
      'mongodb://127.0.0.1:27142/suite_test?retryWrites=true&replicaSet=rs-test-27142');
  }
  for (const original of [uri('localhost:27143'), uri('mongo:27017'), uri('[::1]:27017')]) {
    assert.equal(rewriteTestDatabaseUri(original, target), original);
  }
  assert.equal(rewriteTestDatabaseUri(uri(), undefined), uri());
  assert.throws(() => rewriteTestDatabaseUri(uri(), 'mongodb://db.example:27142/?replicaSet=rs-test-27142'), /host/);
});

test('validates effective driver options before they can override the safe URI', () => {
  assert.throws(() => assertTestDatabaseUri(testDatabaseUriWithOptions(uri(), { dbName: 'production' })), /database name/);
  assert.throws(() => assertTestDatabaseUri(testDatabaseUriWithOptions(uri(), { replicaSet: 'production' })), /replicaSet/);
});

// Stub the driver boundary in a separate process: exercise the actual preload,
// synchronous createConnection contract and child inheritance without a mongod.
test('preload guards and rewrites connect/createConnection/openUri and discovers cwd env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-db-preload-'));
  const preload = new URL('./helpers/await-model-indexes.mjs', import.meta.url).href;
  const mongoosePath = new URL('../node_modules/mongoose/index.js', import.meta.url).href;
  try {
    mkdirSync(join(dir, '.test-mongo'));
    writeFileSync(join(dir, '.test-mongo/env'), 'export TEST_MONGO_URI=mongodb://127.0.0.1:27142/?replicaSet=rs-test-27142\n');
    const script = `
      import assert from 'node:assert/strict';
      import mongoose from ${JSON.stringify(mongoosePath)};
      import { execFileSync } from 'node:child_process';
      const seen = [];
      mongoose.Connection.prototype.createClient = async function(uri) { seen.push(uri); return this; };
      await mongoose.connect('mongodb://localhost:27017/suite_test?replicaSet=rs0');
      await mongoose.createConnection('mongodb://127.0.0.1:27017/suite_test').asPromise();
      await mongoose.createConnection().openUri('mongodb://localhost:27017/suite_test');
      await new mongoose.Mongoose().connect('mongodb://localhost:27017/suite_test');
      assert.equal(seen.length, 4);
      for (const uri of seen) assert.equal(uri, 'mongodb://127.0.0.1:27142/suite_test?replicaSet=rs-test-27142');
      await assert.rejects(mongoose.connect('mongodb://db.example:27017/suite_test'), /host/);
      assert.throws(() => mongoose.createConnection('mongodb://localhost:27017/production'), /database name/);
      await assert.rejects(mongoose.connect('mongodb://localhost:27017/suite_test', {dbName:'production'}), /database name/);
      await assert.rejects(mongoose.connect('mongodb://localhost:27017/production', {dbName:'suite_test'}), /database name/);
      await assert.rejects(mongoose.connect('mongodb://localhost:27017/suite_test?replicaSet=other', {replicaSet:'rs0'}), /replicaSet/);
      await assert.rejects(mongoose.connect('mongodb://localhost:27017/suite_test?replicaSet=other'), /replicaSet/);
      process.env.NODE_ENV = 'production';
      await assert.rejects(mongoose.connect('mongodb://localhost:27017/suite_test'), /NODE_ENV/);
      delete process.env.NODE_ENV;
      assert.equal(seen.length, 4, 'refusals never reach the driver');
      const child = execFileSync(process.execPath, ['--input-type=module', '-e',
        ${JSON.stringify(`import mongoose from ${JSON.stringify(mongoosePath)};
          mongoose.Connection.prototype.createClient = async function(uri) { console.log(uri); return this; };
          await mongoose.connect('mongodb://localhost:27017/child_test');`)}
      ], {cwd: ${JSON.stringify(tmpdir())}, encoding:'utf8'});
      assert.match(child, /127\\.0\\.0\\.1:27142\\/child_test\\?replicaSet=rs-test-27142/);
    `;
    const env = { ...process.env, NODE_ENV: 'test', TEST_DB_SUFFIX: '' };
    delete env.TEST_MONGO_URI;
    delete env.NODE_OPTIONS;
    execFileSync(process.execPath, ['--import', preload, '--input-type=module', '-e', script], { cwd: dir, env, timeout: 15000, stdio: 'pipe' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
