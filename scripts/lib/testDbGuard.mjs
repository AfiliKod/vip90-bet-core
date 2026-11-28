/** Shared, offline safety checks for the test preload and restore tooling. */
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';

const loopbacks = new Set(['127.0.0.1', '::1', 'localhost']);
// These are the only connected server/test databases without "test" in their name.
const legacyNames = new Set(['core_ip9f_provider_fee_api', 'core_ip9f_provider_fee_schedules']);

function refuse(rule) {
  // Never include a URI: it could contain deployment credentials.
  throw new Error(`Test database safety rule: ${rule}`);
}

function parseUri(uri) {
  const match = typeof uri === 'string' && uri.match(/^mongodb:\/\/([^/]+)\/([^?]*)(?:\?([^#]*))?$/i);
  if (!match) refuse('URI must be a mongodb:// URI with an explicit test database');
  const [, authority, database, query = ''] = match;
  const at = authority.lastIndexOf('@');
  const credentials = at < 0 ? '' : authority.slice(0, at + 1);
  const hosts = authority.slice(at + 1).split(',').map((seed) => {
    const host = seed.match(/^(\[[^\]]+\]|[^:\s]+)(?::([0-9]+))?$/);
    if (!host) refuse('host must be loopback (or the explicit CI service host)');
    return { name: host[1].replace(/^\[|\]$/g, '').toLowerCase(), port: Number(host[2] || 27017) };
  });
  let db;
  try { db = decodeURIComponent(database); } catch { refuse('database name must be valid URI encoding'); }
  return { credentials, hosts, db, query: new URLSearchParams(query) };
}

function formatUri({ credentials, hosts, db, query }) {
  const authority = hosts.map(({ name, port }) => `${name.includes(':') ? `[${name}]` : name}:${port}`).join(',');
  const qs = query.toString();
  return `mongodb://${credentials}${authority}/${encodeURIComponent(db)}${qs ? `?${qs}` : ''}`;
}

function normaliseUri(uri) {
  const parsed = parseUri(uri);
  parsed.credentials = ''; // Different credentials still address the same database.
  parsed.hosts = parsed.hosts.map(({ name, port }) => ({ name: loopbacks.has(name) ? 'localhost' : name, port }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.port - b.port);
  parsed.query = new URLSearchParams([...parsed.query].map(([key, value]) => [key.toLowerCase(), value]).sort());
  return formatUri(parsed);
}

/**
 * Pure: env is supplied by the caller. serverDatabaseUris contains MONGODB_URI /
 * MONGO_URI parsed from server/.env by readTestDatabaseEnvironment(), never the
 * process's test URI overrides. Throws before any network operation.
 */
export function assertTestDatabaseUri(uri, env = {}) {
  if (env.NODE_ENV === 'production') refuse('NODE_ENV must not be production');
  const { hosts, db, query } = parseUri(uri);
  for (const { name, port } of hosts) {
    if (!loopbacks.has(name) && !(env.CI && name === env.TEST_MONGO_CI_HOST?.toLowerCase())) {
      refuse('host must be loopback (or the explicit CI service host)');
    }
    if (port !== 27017 && !(port >= 27100 && port <= 27199)) refuse('port must be 27017 or 27100–27199');
  }
  // Accept only the standard checkout suffix or the caller's explicit override on legacy names.
  const legacyBase = env.TEST_DB_SUFFIX && db.endsWith(env.TEST_DB_SUFFIX)
    ? db.slice(0, -env.TEST_DB_SUFFIX.length) : db.replace(/_w[0-9a-f]{6}$/, '');
  if (!/test/i.test(db) && !legacyNames.has(legacyBase)) refuse('database name must identify a test database');
  for (const [key, value] of query) {
    if (key.toLowerCase() === 'replicaset' && value !== 'rs0' && !/^rs-test-.+$/.test(value)) {
      refuse('replicaSet must be rs0 or rs-test-*');
    }
  }
  for (const protectedUri of env.serverDatabaseUris || []) {
    let normalised;
    try { normalised = normaliseUri(protectedUri); } catch { continue; }
    if (normaliseUri(uri) === normalised) refuse('URI must not equal a database configured in server/.env');
  }
}

/** Read deployment URIs without loading them into process.env or logging secrets. */
export function readTestDatabaseEnvironment(env = process.env, serverEnvPath = new URL('../../server/.env', import.meta.url)) {
  let deployment = {};
  try { deployment = parse(readFileSync(serverEnvPath)); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { ...env, serverDatabaseUris: [deployment.MONGODB_URI, deployment.MONGO_URI].filter(Boolean) };
}

/** Rewrite only the old local default endpoint; preserve database and other options. */
export function rewriteTestDatabaseUri(uri, isolatedUri) {
  if (!isolatedUri) return uri;
  const parsed = parseUri(uri);
  if (!parsed.hosts.every(({ name, port }) => ['127.0.0.1', 'localhost'].includes(name) && port === 27017)) return uri;
  const target = parseUri(isolatedUri);
  // The env file deliberately has no database; validate the endpoint with a probe name.
  assertTestDatabaseUri(formatUri({ ...target, db: 'test_endpoint' }));
  parsed.hosts = target.hosts;
  for (const key of [...parsed.query.keys()]) {
    if (key.toLowerCase() === 'replicaset') parsed.query.delete(key);
  }
  const replicaSet = [...target.query].find(([key]) => key.toLowerCase() === 'replicaset')?.[1];
  if (replicaSet !== undefined) parsed.query.set('replicaSet', replicaSet);
  return formatUri(parsed);
}

/** Apply driver option overrides before validating the effective database. */
export function testDatabaseUriWithOptions(uri, options = {}) {
  options ??= {};
  if (options.dbName == null && options.replicaSet == null) return uri;
  const parsed = parseUri(uri);
  if (options.dbName != null) parsed.db = options.dbName;
  if (options.replicaSet != null) {
    for (const key of [...parsed.query.keys()]) {
      if (key.toLowerCase() === 'replicaset') parsed.query.delete(key);
    }
    parsed.query.set('replicaSet', options.replicaSet);
  }
  return formatUri(parsed);
}
