/**
 * Upgrade harness database guard.
 *
 * Every harness entry point calls `assertSafeTestUri(uri)` before it connects to,
 * restores into, scans or drops a database. When `scripts/lib/testDbGuard.mjs`
 * exists (task T0.1), its `assertTestDatabaseUri(uri, env)` is the authority.
 * Until then a strict local fallback applies:
 *   - NODE_ENV=production is refused,
 *   - only `mongodb://` URIs whose every host is a loopback address,
 *   - the database name must contain `test` and must not be admin/local/config.
 *
 * A guard module that exists but does not export `assertTestDatabaseUri` fails closed.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { parseMongoUri } from './lib/uri.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SHARED_GUARD_PATH = path.join(HERE, '..', 'lib', 'testDbGuard.mjs');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const RESERVED_DB_NAMES = new Set(['admin', 'local', 'config']);
const ILLEGAL_DB_CHARS = /[/?\\. "$*<>:|\0]/;

export class UnsafeDatabaseError extends Error {
  constructor(message) {
    super(`[upgrade-harness] refusing database: ${message}`);
    this.name = 'UnsafeDatabaseError';
  }
}

/**
 * Strict fallback used while the shared T0.1 guard does not exist.
 * @param {string} uri
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ dbName: string, hosts: string[] }}
 */
export function assertTestDatabaseUriFallback(uri, env = process.env) {
  if (String(env?.NODE_ENV || '').trim().toLowerCase() === 'production') {
    throw new UnsafeDatabaseError('NODE_ENV=production');
  }
  if (typeof uri !== 'string' || !uri) throw new UnsafeDatabaseError('no URI given');
  if (!uri.startsWith('mongodb://')) {
    throw new UnsafeDatabaseError('only mongodb:// URIs on a loopback host are allowed');
  }
  const parsed = parseMongoUri(uri);
  if (!parsed) throw new UnsafeDatabaseError('URI could not be parsed');
  if (parsed.hosts.length === 0) throw new UnsafeDatabaseError('URI has no host');
  for (const host of parsed.hosts) {
    if (!LOOPBACK_HOSTS.has(host.hostname)) {
      throw new UnsafeDatabaseError(`host "${host.hostname}" is not a loopback address`);
    }
  }
  const { dbName } = parsed;
  if (!dbName) throw new UnsafeDatabaseError('URI names no database');
  if (ILLEGAL_DB_CHARS.test(dbName)) {
    throw new UnsafeDatabaseError(`database name "${dbName}" contains illegal characters`);
  }
  if (RESERVED_DB_NAMES.has(dbName.toLowerCase())) {
    throw new UnsafeDatabaseError(`"${dbName}" is a reserved database`);
  }
  if (!/test/i.test(dbName)) {
    throw new UnsafeDatabaseError(`database name "${dbName}" does not contain "test"`);
  }
  return { dbName, hosts: parsed.hosts.map((h) => h.hostname) };
}

const guardCache = new Map();

async function loadSharedGuard(guardPath = SHARED_GUARD_PATH) {
  if (!existsSync(guardPath)) return null;
  let pending = guardCache.get(guardPath);
  if (!pending) {
    pending = import(pathToFileURL(guardPath).href)
      .then((mod) => {
        if (typeof mod.assertTestDatabaseUri !== 'function') {
          throw new UnsafeDatabaseError(
            `${path.basename(guardPath)} exists but does not export assertTestDatabaseUri`,
          );
        }
        return mod.assertTestDatabaseUri;
      })
      .catch((err) => {
        guardCache.delete(guardPath);
        throw err;
      });
    guardCache.set(guardPath, pending);
  }
  return pending;
}

/**
 * Throws unless `uri` is a disposable local test database.
 * @param {string} uri
 * @param {Record<string, string|undefined>} [env]
 * @param {{ sharedGuardPath?: string }} [options]
 */
export async function assertSafeTestUri(uri, env = process.env, options = {}) {
  const shared = await loadSharedGuard(options.sharedGuardPath ?? SHARED_GUARD_PATH);
  if (shared) {
    await shared(uri, env);
    return { guard: 'shared' };
  }
  assertTestDatabaseUriFallback(uri, env);
  return { guard: 'fallback' };
}

export const assertTestDatabaseUri = assertSafeTestUri;
