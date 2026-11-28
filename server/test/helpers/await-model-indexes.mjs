/**
 * Test-only preload (`node --test --import ./server/test/helpers/await-model-indexes.mjs`).
 *
 * 1. Mongoose builds indexes in the background after connect. On a fresh database a
 *    test can run before a unique or TTL index exists and pass or fail by timing
 *    (seen in CI: duplicate-key, TTL and first-transaction-write tests). After every
 *    mongoose.connect() this waits for the indexes of every model loaded so far.
 *    Index build errors are left to the tests that look for them.
 *
 * 2. Outside CI, several checkouts (git worktrees) of this repository may run the
 *    suite at the same time against one local MongoDB. Test files use fixed database
 *    names, so parallel runs overwrite each other's data and fail at random. Unless
 *    CI is set, every database name gets a short suffix derived from the checkout
 *    path (override with TEST_DB_SUFFIX; set it to an empty string to disable).
 *
 * 3. Suffixed databases are dropped when the test process is about to exit, so many
 *    checkouts do not pile up databases (MongoDB keeps one file per collection and
 *    index; a local mongod crashed at its open-file limit on 2026-11-12).
 *
 * 4. Guard every connection and redirect local default URIs to TEST_MONGO_URI
 *    (or .test-mongo/env). Index waiting and checkout suffixes remain in effect.
 */
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import {
  assertTestDatabaseUri, readTestDatabaseEnvironment,
  rewriteTestDatabaseUri, testDatabaseUriWithOptions,
} from '../../../scripts/lib/testDbGuard.mjs';
export { assertTestDatabaseUri, rewriteTestDatabaseUri } from '../../../scripts/lib/testDbGuard.mjs';

// Child test probes may change cwd and do not inherit the test runner's --import.
// Propagate the selected endpoint, suffix and preload through their environment.
if (!process.env.TEST_MONGO_URI) {
  try {
    const local = parse(readFileSync('.test-mongo/env'));
    if (local.TEST_MONGO_URI) process.env.TEST_MONGO_URI = local.TEST_MONGO_URI;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const preloadOption = `--import=${import.meta.url}`;
if (!(process.env.NODE_OPTIONS || '').includes(preloadOption)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} ${preloadOption}`.trim();
}
process.env.TEST_DB_SUFFIX ??= dbSuffix();

function dbSuffix() {
  if (process.env.TEST_DB_SUFFIX !== undefined) return process.env.TEST_DB_SUFFIX;
  if (process.env.CI) return '';
  return `_w${createHash('sha1').update(process.cwd()).digest('hex').slice(0, 6)}`;
}

/** Append the suffix to the database name of a mongodb:// URI (keeps query string). */
export function isolateUri(uri, suffix = dbSuffix()) {
  if (!suffix || typeof uri !== 'string') return uri;
  const match = uri.match(/^(mongodb(?:\+srv)?:\/\/[^/]+\/)([^?]*)(\?.*)?$/);
  if (!match) return uri;
  const [, prefix, db, query = ''] = match;
  if (!db || db.endsWith(suffix)) return uri;
  return `${prefix}${db}${suffix}${query}`;
}

const originalConnect = mongoose.connect.bind(mongoose);
const originalOpenUri = mongoose.Connection.prototype.openUri;
// Track the full URI so cleanup never reconnects to a different worktree's mongod.
const isolatedDatabases = new Set();
let cleaned = false;

// Every Mongoose connection passes here, including createConnection/openUri and
// separate Mongoose instances. No tests currently import MongoClient directly.
mongoose.Connection.prototype.openUri = function guardedOpenUri(uri, options = {}) {
  const env = readTestDatabaseEnvironment();
  assertTestDatabaseUri(uri, env); // Overrides/rewrite/suffix must not hide a deployment URI.
  const effective = testDatabaseUriWithOptions(uri, options);
  assertTestDatabaseUri(effective, env);
  const rewritten = rewriteTestDatabaseUri(effective, process.env.TEST_MONGO_URI);
  const isolated = isolateUri(rewritten);
  assertTestDatabaseUri(isolated, env);
  const forwarded = { ...options };
  delete forwarded.dbName;
  delete forwarded.replicaSet;
  if (isolated !== rewritten) isolatedDatabases.add(isolated);
  return originalOpenUri.call(this, isolated, forwarded);
};

process.once('beforeExit', async () => {
  if (cleaned || isolatedDatabases.size === 0) return;
  cleaned = true;
  for (const uri of isolatedDatabases) {
    let conn;
    try {
      conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 2000 }).asPromise();
      await conn.dropDatabase();
    } catch { /* best effort: never fail a test run on cleanup */ }
    finally { await conn?.close().catch(() => {}); }
  }
  await mongoose.disconnect().catch(() => {});
});

mongoose.connect = async function connectAndAwaitIndexes(uri, ...rest) {
  const result = await originalConnect(uri, ...rest);
  await Promise.all(Object.values(mongoose.models).map((model) => model.init().catch(() => {})));
  return result;
};
