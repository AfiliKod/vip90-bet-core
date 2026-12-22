/**
 * Where a CORE secret's value comes from (docs/product/02-yapilandirma.md).
 * Two sources, detected per secret name:
 *
 * - `env` — the variable itself in the environment (`.env` / `EnvironmentFile`). Fine for development and
 *   tests; in production CORE's hot custodial wallet keys (`CRYPTO_SEED_PHRASE`, `HOT_WALLET_PRIVATE_KEY`) may
 *   not come from here (`secretPolicy.js`), and other CORE secrets in `env` are reported as warnings.
 * - `file` — a regular file named exactly like the variable in a credentials directory: `$SECRETS_DIR`, or
 *   systemd's `$CREDENTIALS_DIRECTORY` (`LoadCredential=` / `LoadCredentialEncrypted=`). Permission check
 *   accepts owner-only (`0400`, `0600`) and group-readable (`0440`, `0640` — systemd `LoadCredential=` creates
 *   `0440` files) and refuses world-accessible (`o+rwx`), group-writable (`g+w`), or executable (`+x`) files.
 *   One trailing newline is stripped. The secret then lives outside the app tree and process environment.
 *
 * A secret set in more than one place (`env` AND `file`) is refused: one source per secret, so a stale copy
 * cannot win silently.
 *
 * Note: Non-custodial chain signing keys (`NC_*_KEY`) and AWS KMS signer backends / KMS envelopes belong to
 * the optional NC product module, not CORE.
 *
 * Pure Node (`node:fs`, `node:path`): no external dependencies. Values are never logged; errors name the
 * variable and the source, never the value.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SECRET_SOURCES = Object.freeze(['env', 'file']);

const NAME_RE = /^[A-Z][A-Z0-9_]{0,127}$/;

// Bits refused on a credential file:
// - 0o007: any world access (world-readable, world-writable, world-executable)
// - 0o020: group-writable
// - 0o110: owner- or group-executable
// Accepts 0400, 0440 (systemd LoadCredential default), 0600, 0640.
const FORBIDDEN_MODE_MASK = 0o137;

const isSet = (v) => v !== undefined && v !== null && String(v).trim() !== '';

export function isProduction(env = process.env) {
  return String(env.NODE_ENV ?? '').trim() === 'production';
}

function checkName(name) {
  if (!NAME_RE.test(String(name))) throw new Error(`invalid secret name ${JSON.stringify(name)}`);
  return name;
}

/**
 * The credentials directory: `SECRETS_DIR`, else systemd's `CREDENTIALS_DIRECTORY`, else `null`.
 * A relative path is refused (it would resolve against the working directory, i.e. the app tree).
 */
export function credentialsDir(env = process.env) {
  const raw = isSet(env.SECRETS_DIR) ? env.SECRETS_DIR : env.CREDENTIALS_DIRECTORY;
  if (!isSet(raw)) return null;
  const dir = String(raw).trim();
  if (!path.isAbsolute(dir)) throw new Error('SECRETS_DIR / CREDENTIALS_DIRECTORY must be an absolute path');
  return dir;
}

/**
 * Reads `<dir>/<name>`: `undefined` when there is no such file.
 * Accepts regular files with mode `0400`, `0440` (systemd `LoadCredential=`), `0600`, or `0640`.
 * Refuses non-regular files and any file that is world-accessible, group-writable, or executable.
 *
 * @param {string} dir
 * @param {string} name
 * @param {{ fs?: Pick<typeof fs, 'statSync'|'readFileSync'> }} [deps]
 */
export function readCredentialFile(dir, name, { fs: fsImpl = fs } = {}) {
  checkName(name);
  const file = path.join(dir, name);
  let st;
  try {
    st = fsImpl.statSync(file);
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return undefined;
    throw new Error(`${name}: cannot stat the credential file (${e?.code || e?.message || e})`);
  }
  if (!st.isFile()) throw new Error(`${name}: the credential is not a regular file`);
  if ((st.mode & FORBIDDEN_MODE_MASK) !== 0) {
    const mode = (st.mode & 0o777).toString(8).padStart(4, '0');
    throw new Error(
      `${name}: the credential file is mode ${mode}; must not be world-accessible, group-writable or executable (chmod 0400 or 0440)`,
    );
  }
  const raw = String(fsImpl.readFileSync(file, 'utf8'));
  const value = raw.replace(/\r?\n$/, '');
  return value.trim() === '' ? undefined : value.trim();
}

/** Where `name` is set in `env` / the credentials directory, without reading a value: a list of sources. */
export function locateSecret(name, env = process.env, { fs: fsImpl = fs } = {}) {
  checkName(name);
  const found = [];
  if (isSet(env[name])) found.push('env');
  const dir = credentialsDir(env);
  if (dir) {
    try {
      if (fsImpl.statSync(path.join(dir, name))) found.push('file');
    } catch (e) {
      if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') {
        throw new Error(`${name}: cannot stat the credential file (${e?.code || e})`);
      }
    }
  }
  return found;
}

function oneSource(name, found) {
  if (found.length > 1) {
    throw new Error(`${name} is set in more than one place (${found.join(', ')}); keep exactly one source`);
  }
  return found[0];
}

/**
 * Resolves one secret: `{ value, source }`, or `{ value: undefined, source: null }` when it is set nowhere.
 *
 * @param {string} name
 * @param {{ env?: Record<string, string|undefined>, fs?: Pick<typeof fs, 'statSync'|'readFileSync'> }} [opts]
 */
export async function resolveSecret(name, { env = process.env, fs: fsImpl = fs } = {}) {
  const source = oneSource(name, locateSecret(name, env, { fs: fsImpl }));
  if (!source) return { value: undefined, source: null };
  if (source === 'env') return { value: String(env[name]).trim(), source };
  return { value: readCredentialFile(credentialsDir(env), name, { fs: fsImpl }), source };
}

/**
 * Resolves `names` and returns a copy of `env` in which each one found in a file is set to its value
 * (the input object, e.g. `process.env`, is not changed), plus where each came from.
 *
 * @returns {Promise<{ env: Record<string, string|undefined>, sources: Record<string, 'env'|'file'> }>}
 */
export async function resolveSecretEnv(env = process.env, names = [], deps = {}) {
  const out = { ...env };
  const sources = {};
  for (const name of names) {
    const { value, source } = await resolveSecret(name, { ...deps, env });
    if (value === undefined) continue;
    out[name] = value;
    sources[name] = source;
  }
  return { env: out, sources };
}

/**
 * Reads a secret synchronously (env or credential file). Throws if set in more than one place
 * or if the credential file has invalid permissions.
 */
export function readSecretSync(name, env = process.env, deps = {}) {
  // Hot path (JWT verify on every request): a value read from a credential file is cached per
  // process, so a request does no synchronous file I/O. Only for the real environment and file
  // system; a credential file changes only on a restart (systemd LoadCredential=).
  const cacheable = env === process.env && !deps.fs;
  const key = cacheable ? `${name}\0${credentialsDir(env) || ''}\0${isSet(env[name]) ? 'env' : ''}` : null;
  if (key && fileSecretCache.has(key)) return fileSecretCache.get(key);
  const source = oneSource(name, locateSecret(name, env, deps));
  if (!source) return undefined;
  if (source === 'env') return String(env[name]).trim();
  const value = readCredentialFile(credentialsDir(env), name, deps);
  if (key && value !== undefined) fileSecretCache.set(key, value);
  return value;
}

const fileSecretCache = new Map();

/** Tests: forget values cached by `readSecretSync`. */
export function clearSecretCache() {
  fileSecretCache.clear();
}

/** Where each of `names` comes from (no values): `{ NAME: 'env'|'file'|null|'conflict'|'unreadable' }`. */
export function describeSecretSources(names, env = process.env, deps = {}) {
  const out = {};
  for (const name of names) {
    let found;
    try {
      found = locateSecret(name, env, deps);
    } catch {
      out[name] = 'unreadable';
      continue;
    }
    out[name] = found.length > 1 ? 'conflict' : (found[0] ?? null);
  }
  return out;
}
