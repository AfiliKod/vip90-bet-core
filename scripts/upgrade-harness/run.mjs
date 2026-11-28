#!/usr/bin/env node
/**
 * Upgrade harness runner.
 *
 * Workflow:
 *   1. Guard target URI (`resolveSafeTestUri`: guard + redirect to the isolated test instance).
 *   2. Restore snapshot archive (or build a named synthetic fixture) into a fresh
 *      local test database.
 *   3. Run migrations through the real `discoverMigrations` + `createMigrationRunner`
 *      pipeline in `single` mode, then optionally in `multi` mode.
 *   4. Execute default + custom assertion modules.
 *   5. Print a structured report and exit 1 on failure.
 *
 * CLI:
 *   node scripts/upgrade-harness/run.mjs --archive <file> --uri <mongodb://...> [--multi]
 *   node scripts/upgrade-harness/run.mjs --fixture legacyBet2026_10 --uri <mongodb://...> [--multi]
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MongoClient } from 'mongodb';
import { discoverMigrations } from '../../server/migrations/index.js';
import { createMigrationRunner } from '../../server/migrations/runner.js';
import {
  refreshTenantIdBackfillGate,
  setTenantIdBackfillComplete,
} from '../../server/src/config/tenancy.js';
import Migration from '../../server/src/models/Migration.js';
import { setDefaultTenantId } from '../../server/src/tenancy/defaultTenantId.js';
import { runDefaultAssertions } from './assertions/defaultAssertions.mjs';
import { resolveSafeTestUri } from './guard.mjs';
import { mongoose } from './lib/serverDeps.mjs';
import { dbNameOf, withDbName } from './lib/uri.mjs';
import { restoreArchive } from './restore.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export class MigrationInterruptedError extends Error {
  constructor(count, lastMigration) {
    super(`Stopped intentionally after ${count} applied migration(s) (last: ${lastMigration})`);
    this.name = 'MigrationInterruptedError';
    this.appliedCount = count;
    this.lastMigration = lastMigration;
  }
}

/**
 * Resolve an archive path directly or relative to `$UPGRADE_FIXTURES_DIR`.
 */
export function resolveArchivePath(archivePath, env = process.env) {
  if (!archivePath) return null;
  const direct = path.resolve(archivePath);
  if (existsSync(direct)) return direct;
  if (!path.isAbsolute(archivePath) && env.UPGRADE_FIXTURES_DIR) {
    const inFixturesDir = path.resolve(env.UPGRADE_FIXTURES_DIR, archivePath);
    if (existsSync(inFixturesDir)) return inFixturesDir;
  }
  return direct;
}

async function resolveFixtureBuilder(fixtureSpec) {
  if (typeof fixtureSpec === 'function') return fixtureSpec;
  const candidate = existsSync(path.resolve(fixtureSpec))
    ? path.resolve(fixtureSpec)
    : path.join(HERE, 'fixtures', fixtureSpec.endsWith('.mjs') ? fixtureSpec : `${fixtureSpec}.mjs`);
  const mod = await import(pathToFileURL(candidate).href);
  const fn = mod.buildLegacyFixture || mod.seedLegacyBet2026_10 || mod.default;
  if (typeof fn !== 'function') {
    throw new Error(`Fixture module ${candidate} does not export a builder function`);
  }
  return fn;
}

async function loadAssertionModule(spec) {
  if (typeof spec === 'function') return spec;
  const resolved = path.resolve(spec);
  const mod = await import(pathToFileURL(resolved).href);
  const fn = mod.runAssertions || mod.default;
  if (typeof fn !== 'function') {
    throw new Error(`Assertion module ${resolved} does not export runAssertions or default`);
  }
  return fn;
}

/**
 * Snapshot collection document counts and normalised index definitions for
 * idempotency comparisons (U6 / U6b).
 */
export async function collectDbState(db) {
  const infos = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((name) => !name.startsWith('system.'))
    .sort();

  const counts = {};
  const indexes = {};
  for (const name of infos) {
    const coll = db.collection(name);
    counts[name] = await coll.countDocuments({});
    const rawIdx = await coll.listIndexes().toArray();
    indexes[name] = rawIdx
      .map((idx) => ({
        name: idx.name,
        key: idx.key,
        unique: Boolean(idx.unique),
        sparse: Boolean(idx.sparse),
        partialFilterExpression: idx.partialFilterExpression ?? null,
        expireAfterSeconds: idx.expireAfterSeconds ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return { counts, indexes };
}

async function runRealMigrations({ targetVersion, stopAfter } = {}) {
  const migrations = await discoverMigrations();
  const appliedThisPass = [];
  const runner = createMigrationRunner({
    migrations,
    getApplied: async () => (await Migration.find().select('name').lean()).map((r) => r.name),
    markApplied: async ({ name, version }) => {
      await Migration.updateOne({ name }, { $setOnInsert: { name, version } }, { upsert: true });
    },
  });

  try {
    const res = await runner.applyAll({
      targetVersion,
      onApply: (m) => {
        appliedThisPass.push({ name: m.name, version: m.version });
        if (Number.isInteger(stopAfter) && stopAfter > 0 && appliedThisPass.length >= stopAfter) {
          throw new MigrationInterruptedError(appliedThisPass.length, m.name);
        }
      },
    });
    return { ...res, interrupted: false };
  } catch (err) {
    if (err instanceof MigrationInterruptedError) {
      return {
        applied: appliedThisPass,
        skipped: 0,
        deferred: [],
        interrupted: true,
        stoppedAfter: err.appliedCount,
        lastMigration: err.lastMigration,
      };
    }
    throw err;
  }
}

function withEnvOverrides(overrides, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of saved.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return Promise.resolve().then(fn).finally(restore);
}

/**
 * Execute an upgrade test run against `targetUri`.
 *
 * @param {{
 *   archive?: string|null,
 *   fixture?: string|Function|null,
 *   targetUri: string,
 *   multi?: boolean,
 *   mode?: 'single'|'multi',
 *   stopAfter?: number|null,
 *   skipRestore?: boolean,
 *   skipAssertions?: boolean,
 *   assertionModules?: Array<string|Function>,
 *   keepConnection?: boolean,
 *   backend?: 'auto'|'cli'|'driver',
 *   targetVersion?: string
 * }} options
 */
export async function runUpgrade({
  archive = null,
  fixture = null,
  targetUri,
  multi = false,
  mode = 'single',
  stopAfter = null,
  skipRestore = false,
  skipAssertions = false,
  assertionModules = [],
  keepConnection = false,
  backend = 'auto',
  targetVersion = undefined,
} = {}) {
  const startMs = Date.now();
  targetUri = await resolveSafeTestUri(targetUri, process.env);

  if (!skipRestore && !archive && !fixture) {
    throw new Error('runUpgrade requires either `archive`, `fixture`, or `skipRestore: true`');
  }

  // Restore or seed BEFORE `mongoose.connect` so `dropDatabase()` never wipes out
  // Mongoose's per-connection `model.init()` schema indexes on already-loaded models.
  if (!skipRestore) {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    setDefaultTenantId(null);
    setTenantIdBackfillComplete(false);
    if (archive) {
      const resolvedArchive = resolveArchivePath(archive, process.env);
      await restoreArchive(resolvedArchive, targetUri, { backend });
    } else if (fixture) {
      const client = new MongoClient(targetUri);
      await client.connect();
      try {
        const db = client.db(dbNameOf(targetUri));
        await db.dropDatabase();
        const buildFixture = await resolveFixtureBuilder(fixture);
        await buildFixture(db);
      } finally {
        await client.close();
      }
    }
  }

  const targetDbReq = dbNameOf(targetUri);
  if (mongoose.connection.readyState === 1 && mongoose.connection.name !== targetDbReq) {
    await mongoose.disconnect();
  }
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(targetUri);
  }

  let effectiveUri = withDbName(targetUri, mongoose.connection.name);
  effectiveUri = await resolveSafeTestUri(effectiveUri, process.env);

  const report = {
    ok: false,
    dbName: mongoose.connection.name,
    targetUri,
    effectiveUri,
    single: null,
    multi: null,
    assertions: [],
    state: null,
    durationMs: 0,
    error: null,
  };

  try {
    const assertionRunners = skipAssertions
      ? []
      : [runDefaultAssertions, ...(await Promise.all(assertionModules.map(loadAssertionModule)))];

    if (mode === 'single') {
      report.single = await withEnvOverrides(
        { TENANCY_MODE: 'single', TENANCY_ENFORCEMENT: undefined },
        async () => {
          const res = await runRealMigrations({ targetVersion, stopAfter });
          await refreshTenantIdBackfillGate();
          return res;
        },
      );

      if (!report.single.interrupted && !skipAssertions && !multi) {
        for (const fn of assertionRunners) {
          const checks = await fn({ db: mongoose.connection.db, mode: 'single', mongoose });
          if (Array.isArray(checks)) report.assertions.push(...checks);
        }
      }
    }

    if ((multi || mode === 'multi') && !report.single?.interrupted) {
      report.multi = await withEnvOverrides(
        {
          TENANCY_MODE: 'multi',
          TENANCY_ENFORCEMENT: 'enforce',
          JWT_STAFF_SECRET: process.env.JWT_STAFF_SECRET || 'upgrade-harness-staff-secret-placeholder',
          OPERATOR_SECRET_ENCRYPTION_KEY:
            process.env.OPERATOR_SECRET_ENCRYPTION_KEY || '0123456789abcdef'.repeat(4),
        },
        async () => runRealMigrations({ targetVersion, stopAfter: mode === 'multi' ? stopAfter : null }),
      );

      if (!report.multi.interrupted && !skipAssertions) {
        for (const fn of assertionRunners) {
          const checks = await fn({ db: mongoose.connection.db, mode: 'multi', mongoose });
          if (Array.isArray(checks)) report.assertions.push(...checks);
        }
      }
    }

    // Ensure any background Mongoose autoIndex builds triggered when migrations
    // dynamically loaded models have settled before snapshotting DB state.
    await Promise.all(Object.values(mongoose.models).map((m) => m.init().catch(() => {})));

    report.state = await collectDbState(mongoose.connection.db);
    const failedAssertions = report.assertions.filter((a) => !a.ok);
    report.ok = failedAssertions.length === 0;
  } catch (err) {
    report.ok = false;
    report.error = err?.message || String(err);
  } finally {
    report.durationMs = Date.now() - startMs;
    if (!keepConnection && mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  return report;
}

export function formatUpgradeReport(report) {
  const lines = [];
  lines.push(`=== Upgrade Harness Report (${report.ok ? 'PASS' : 'FAIL'}) ===`);
  lines.push(`Database: ${report.dbName} (${report.durationMs} ms)`);
  if (report.single) {
    lines.push(
      `Single mode: applied=${report.single.applied.length} skipped=${report.single.skipped} deferred=${report.single.deferred.length}${report.single.interrupted ? ` [interrupted after ${report.single.stoppedAfter}]` : ''}`,
    );
  }
  if (report.multi) {
    lines.push(
      `Multi mode:  applied=${report.multi.applied.length} skipped=${report.multi.skipped} deferred=${report.multi.deferred.length}`,
    );
  }
  if (report.assertions.length > 0) {
    const passed = report.assertions.filter((a) => a.ok).length;
    lines.push(`Assertions:  ${passed}/${report.assertions.length} passed`);
    for (const a of report.assertions) {
      lines.push(`  [${a.ok ? 'PASS' : 'FAIL'}] ${a.name} — ${a.detail}`);
    }
  }
  if (report.error) {
    lines.push(`Error: ${report.error}`);
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {
    archive: null,
    fixture: null,
    targetUri:
      process.env.UPGRADE_TEST_MONGODB_URI ||
      'mongodb://127.0.0.1:27017/vip90_upgrade_harness_test',
    multi: false,
    stopAfter: null,
    skipRestore: false,
    assertionModules: [],
    backend: 'auto',
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--archive') opts.archive = argv[++i];
    else if (arg === '--fixture') opts.fixture = argv[++i];
    else if (arg === '--uri') opts.targetUri = argv[++i];
    else if (arg === '--multi') opts.multi = true;
    else if (arg === '--stop-after') opts.stopAfter = Number.parseInt(argv[++i], 10);
    else if (arg === '--skip-restore') opts.skipRestore = true;
    else if (arg === '--assert') opts.assertionModules.push(argv[++i]);
    else if (arg === '--driver') opts.backend = 'driver';
    else if (arg === '--cli') opts.backend = 'cli';
    else if (arg === '--json') opts.json = true;
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.skipRestore && !opts.archive && !opts.fixture) {
    console.error(
      'Usage: node scripts/upgrade-harness/run.mjs (--archive <path> | --fixture <name>) [--uri <testUri>] [--multi] [--stop-after <N>] [--assert <module>] [--json]',
    );
    process.exit(2);
  }
  try {
    const report = await runUpgrade(opts);
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatUpgradeReport(report));
    }
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(`[upgrade-harness] fatal error: ${err?.message || err}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
