#!/usr/bin/env node
/**
 * Rollback rehearsal (row U8): start a previous CORE release against a database the current
 * release has upgraded, and check that it serves `/api/health`.
 *
 * 1. Checks out `ref` (default `origin/main`, the last released line) into a temporary
 *    detached git worktree outside the repository.
 * 2. Server dependencies: when that release's `server/package-lock.json` pins the same packages
 *    as this checkout's, its `server/node_modules` is a symlink to this checkout's; otherwise
 *    `npm ci --prefix server --ignore-scripts` installs them (network required).
 * 3. Boots `server/src/server.js` with a clean environment: the guarded isolated test database,
 *    an ephemeral port, throwaway secrets, `NODE_ENV=development`. Product modules of this
 *    checkout are not present in the temporary worktree, so the previous CORE boots alone.
 * 4. Polls `GET /api/health` (and records `GET /api/health/status`), keeps the process running a
 *    few more seconds to catch a crash in the boot jobs, then stops it (SIGTERM, then SIGKILL).
 * 5. Removes the worktree (the dependency symlink is unlinked first, never followed).
 *
 * The database must already be upgraded; this tool never migrates. Every URI passes the
 * harness guard (`resolveSafeTestUri`).
 *
 * CLI: node scripts/upgrade-harness/rollback.mjs --uri <mongodb://...test...> [--ref origin/main] [--mode single|multi] [--host <tenant host>] [--json]
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSafeTestUri } from './guard.mjs';
import { REPO_ROOT } from './lib/serverDeps.mjs';

const git = (args, opts = {}) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** The packages a lock file pins, without the root project's own version. */
function lockedPackages(text) {
  const lock = JSON.parse(text);
  const packages = { ...(lock.packages ?? {}) };
  delete packages[''];
  return JSON.stringify(packages);
}

/** GET with an explicit Host header (multi mode resolves the tenant from it). */
function get(base, pathname, host, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base);
    const req = httpRequest({ hostname: url.hostname, port: url.port, path: url.pathname, method: 'GET', headers: host ? { host } : {}, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function waitForHealth(base, child, timeoutMs, host) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return { ok: false, reason: `process exited with code ${child.exitCode}` };
    try {
      const res = await get(base, '/api/health', host, 2000);
      if (res.status === 200 && res.body?.ok === true) return { ok: true, body: res.body };
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err?.code || err?.message;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ok: false, reason: `no healthy answer within ${timeoutMs} ms (last: ${last})` };
}

function stop(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const killer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.once('exit', (code, signal) => { clearTimeout(killer); resolve(code ?? signal); });
    child.kill('SIGTERM');
  });
}

/**
 * @param {{ targetUri: string, ref?: string, mode?: 'single'|'multi', timeoutMs?: number, settleMs?: number, extraEnv?: object, host?: string|null }} options
 *   `host`: the Host header of the health requests (multi mode answers 404 for a host no tenant owns).
 * @returns {Promise<{ ok: boolean, ref: string, commit: string, version: string|null, mode: string, deps: string, health?: object, status?: object, reason?: string, logTail: string[] }>}
 */
export async function bootPreviousRelease({
  targetUri, ref = 'origin/main', mode = 'single', timeoutMs = 120_000, settleMs = 5_000, extraEnv = {}, host = null,
} = {}) {
  const uri = await resolveSafeTestUri(targetUri, process.env);
  const commit = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  let version = null;
  try { version = JSON.parse(git(['show', `${commit}:package.json`])).version ?? null; } catch { /* no root package.json */ }
  const dir = mkdtempSync(path.join(os.tmpdir(), `vip90-prev-release-${commit.slice(0, 8)}-`));
  rmdirSync(dir); // `git worktree add` creates it
  const result = { ok: false, ref, commit, version, mode, deps: null, logTail: [] };
  git(['worktree', 'add', '--detach', dir, commit]);
  const depsLink = path.join(dir, 'server', 'node_modules');
  let child = null;
  try {
    const hostLock = readFileSync(path.join(REPO_ROOT, 'server', 'package-lock.json'), 'utf8');
    const prevLock = readFileSync(path.join(dir, 'server', 'package-lock.json'), 'utf8');
    if (lockedPackages(hostLock) === lockedPackages(prevLock) && existsSync(path.join(REPO_ROOT, 'server', 'node_modules'))) {
      symlinkSync(path.join(REPO_ROOT, 'server', 'node_modules'), depsLink, 'dir');
      result.deps = 'linked (same server lock file)';
    } else {
      execFileSync('npm', ['ci', '--prefix', path.join(dir, 'server'), '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'ignore' });
      result.deps = 'npm ci (server lock file differs)';
    }

    const port = await freePort();
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'development',
      PORT: String(port),
      MONGODB_URI: uri,
      CLIENT_URL: `http://127.0.0.1:${port}`,
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      JWT_STAFF_SECRET: randomBytes(32).toString('hex'),
      OPERATOR_SECRET_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      TENANCY_MODE: mode,
      // Multi mode requires PLATFORM_HOST from T9.1 F-7; a placeholder that no tenant host uses.
      ...(mode === 'multi' ? { TENANCY_ENFORCEMENT: 'enforce', PLATFORM_HOST: 'platform.rollback.invalid' } : {}),
      ...extraEnv,
    };
    child = spawn(process.execPath, ['server/src/server.js'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const log = [];
    const keep = (chunk) => {
      for (const line of String(chunk).split('\n')) if (line.trim()) log.push(line.slice(0, 300));
      if (log.length > 400) log.splice(0, log.length - 400);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);

    const base = `http://127.0.0.1:${port}`;
    const health = await waitForHealth(base, child, timeoutMs, host);
    result.host = host;
    if (health.ok) {
      await new Promise((r) => setTimeout(r, settleMs));
      if (child.exitCode !== null) {
        result.reason = `process exited with code ${child.exitCode} after answering /api/health`;
      } else {
        result.ok = true;
        result.health = health.body;
        try {
          const res = await get(base, '/api/health/status', host, 8000);
          result.status = { http: res.status, db: res.body?.db ?? null };
        } catch (err) {
          result.status = { error: err?.message };
        }
        if (result.status?.db && result.status.db !== 'up') {
          result.ok = false;
          result.reason = `/api/health/status reports db ${result.status.db}`;
        }
      }
    } else {
      result.reason = health.reason;
    }
    result.logTail = log.slice(-40);
  } finally {
    if (child) await stop(child);
    try { if (lstatSync(depsLink).isSymbolicLink()) unlinkSync(depsLink); } catch { /* not created */ }
    try { git(['worktree', 'remove', '--force', dir]); } catch { /* reported below */ }
    if (existsSync(dir)) result.cleanup = `temporary worktree left at ${dir}`;
  }
  return result;
}

function parseCliArgs(argv) {
  const opts = { targetUri: null, ref: 'origin/main', mode: 'single', json: false, host: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--uri') opts.targetUri = argv[++i];
    else if (argv[i] === '--ref') opts.ref = argv[++i];
    else if (argv[i] === '--mode') opts.mode = argv[++i];
    else if (argv[i] === '--json') opts.json = true;
    else if (argv[i] === '--host') opts.host = argv[++i];
  }
  return opts;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.targetUri) {
    console.error('Usage: node scripts/upgrade-harness/rollback.mjs --uri <mongodb://...test...> [--ref origin/main] [--mode single|multi] [--json]');
    process.exit(2);
  }
  try {
    const res = await bootPreviousRelease(opts);
    console.log(opts.json ? JSON.stringify(res, null, 2) : `${res.ok ? 'PASS' : 'FAIL'} ${res.ref} (${res.version ?? res.commit.slice(0, 8)}, ${res.mode}): ${res.ok ? 'served /api/health' : res.reason}`);
    process.exit(res.ok ? 0 : 1);
  } catch (err) {
    console.error(`[upgrade-harness] rollback rehearsal failed: ${err?.message || err}`);
    process.exit(1);
  }
}
