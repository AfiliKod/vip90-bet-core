#!/usr/bin/env node
/**
 * Mandatory upgrade suite (acceptance rows U1–U8): `npm run test:upgrade`.
 *
 * Runs every U row against the snapshots through the harness (`run.mjs`), on the isolated test
 * MongoDB of this checkout (`scripts/test-env.sh`; every URI passes `guard.mjs`), and prints a
 * JSON summary on stdout. Exit code 1 when any row fails (or, with `--require-l2`, when the L2
 * archive is missing).
 *
 * Snapshots:
 *   - L1: the synthetic pre-tenancy fixture `fixtures/legacyBet2026_10.mjs` (always run).
 *   - L2: a sanitised production archive kept OUTSIDE the repository: `--l2 <file>`, else
 *     `$UPGRADE_L2_ARCHIVE`, else the newest `L2-*.archive[.gz]` in `$UPGRADE_FIXTURES_DIR`.
 *     Missing: the L2 rows are reported as skipped.
 *
 * Module variants: every row runs with CORE's migrations only (`none`, an install without
 * product modules) and, when product modules are installed in this checkout, with their
 * migrations too (`installed`). Product module rows of their own (their snapshots and data) are
 * run by the module's own suite, which uses this harness.
 *
 * Another snapshot: `--fixture <path>` runs the same rows on a synthetic fixture module instead
 * of L1/L2 (a product module's legacy database, for example). The fixture module exports its
 * builder (as `run.mjs --fixture`) and may export `SNAPSHOT_LABEL` and `UPGRADE_ENV` (environment
 * for every pass, e.g. the legacy configuration a migration reads). `--assert <path>` adds that
 * snapshot's own checks; the module may export `SINGLE_ROW` / `MULTI_ROW` (the row ids its
 * single-mode upgrade and multi-mode switch are reported under, default U1 / U3) and
 * `assertSingle(ctx)` / `assertMulti(ctx)` / `extraRows(ctx)` (see `runCustomHooks`).
 *
 * Rows (snapshot): U1 (L1), U3 (L1, L2), U2 (L2), U6 / U6b / U7 (L1, L2), U8 (L2).
 *   U6 interrupts each pass after N applied migrations for several N (1, the middle, the last
 *   but one), reruns it, and compares collection counts, index definitions and document hashes
 *   with the uninterrupted run. U7 lists the migrations (runner `report()`) before and after
 *   each pass. U8 boots the previous release (`--prev-ref`, default `origin/main`) on the
 *   upgraded L2 database (`rollback.mjs`).
 *
 * CLI:
 *   node scripts/upgrade-harness/suite.mjs [--synthetic-only] [--require-l2] [--l2 <file>]
 *     [--modules both|installed|none] [--rows U1,U3,...] [--prev-ref <git ref>] [--no-rollback]
 *     [--json-out <file>] [--keep]
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const MARKER = '@@UPGRADE_SUITE_RESULT@@';
const ALL_ROWS = ['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U6b', 'U7', 'U8'];

// ---------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const o = {
    child: null, snapshot: null, modules: 'both', rows: ALL_ROWS, l2: null, requireL2: false,
    syntheticOnly: false, prevRef: 'origin/main', rollback: true, jsonOut: null, keep: false,
    fixture: null, assert: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--child') o.child = argv[++i];
    else if (a === '--snapshot') o.snapshot = argv[++i];
    else if (a === '--modules') o.modules = argv[++i];
    else if (a === '--rows') o.rows = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--l2') o.l2 = argv[++i];
    else if (a === '--require-l2') o.requireL2 = true;
    else if (a === '--synthetic-only') o.syntheticOnly = true;
    else if (a === '--prev-ref') o.prevRef = argv[++i];
    else if (a === '--no-rollback') o.rollback = false;
    else if (a === '--json-out') o.jsonOut = argv[++i];
    else if (a === '--keep') o.keep = true;
    else if (a === '--fixture') o.fixture = path.resolve(argv[++i]);
    else if (a === '--assert') o.assert = path.resolve(argv[++i]);
    else throw new Error(`unknown option ${a}`);
  }
  for (const r of o.rows) if (!ALL_ROWS.includes(r)) throw new Error(`unknown row ${r} (rows: ${ALL_ROWS.join(', ')})`);
  if (!['both', 'installed', 'none'].includes(o.modules)) throw new Error('--modules must be both, installed or none');
  return o;
}

/** The L2 archive: explicit path, `$UPGRADE_L2_ARCHIVE`, or the newest `L2-*` archive in `$UPGRADE_FIXTURES_DIR`. */
export function findL2Archive(explicit, env = process.env) {
  if (explicit) return path.resolve(explicit);
  if (env.UPGRADE_L2_ARCHIVE) return path.resolve(env.UPGRADE_L2_ARCHIVE);
  const dir = env.UPGRADE_FIXTURES_DIR;
  if (!dir || !existsSync(dir)) return null;
  const candidates = readdirSync(dir)
    .filter((f) => /^L2-.*\.archive(\.gz)?$/i.test(f))
    .map((f) => path.join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return candidates[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Child: one snapshot × module variant, several rows
// ---------------------------------------------------------------------------------------------

/** Collections the multi-mode switch is designed to write (platform bootstrap, compliance, finance map). */
const MULTI_SWITCH_WRITES = new Set([
  'migrations', // the four multi-only records
  'permissions', 'roles', 'settings', // platform-001-bootstrap: permissions, role templates, platform settings
  'compliancepolicies', 'jurisdictions', // compliance-001-policies: platform default and jurisdiction policies
]);
const USER_IDENTITY_FIELDS = new Set(['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId', 'palaceUserCode']);
// Seed models whose global uniques tenancy-008 (0014, SEED_UNIQUE_FIELDS) replaces with tenant compounds in multi mode.
const SEED_UNIQUE_FIELDS_BY_COLLECTION = Object.freeze({
  viplevels: ['level'], staticpages: ['slug'], systemmailtemplates: ['event'], smstemplates: ['key'],
  chatrooms: ['name', 'slug'], riskrules: ['name'], playersegments: ['slug'],
});

async function runChild(o) {
  const run = await import('./run.mjs');
  const { runUpgrade, listMigrations, harnessMigrations } = run;
  const expect = await import('./assertions/migrationExpectations.mjs');
  const idem = await import('./assertions/idempotency.mjs');
  const accounts = await import('./assertions/legacyAccounts.mjs');
  const { mongoose } = await import('./lib/serverDeps.mjs');
  const { withDbName } = await import('./lib/uri.mjs');
  const { MongoClient } = await import('mongodb');

  const results = [];
  const created = new Set();
  const { resolveSafeTestUri } = await import('./guard.mjs');
  // Resolved once through the guard: every database of this child lives on the isolated instance.
  const base = await resolveSafeTestUri(
    process.env.UPGRADE_TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/vip90_upgrade_suite_test', process.env,
  );
  const tag = randomBytes(3).toString('hex');
  const dbUri = (name) => {
    const uri = withDbName(base, `upg_${o.snapshot.toLowerCase()}_${o.modules}_${name}_${tag}_test`);
    created.add(uri);
    return uri;
  };
  const custom = Boolean(o.fixture);
  const fixtureMod = custom ? await import(pathToFileURL(o.fixture).href) : null;
  const hooks = o.assert ? await import(pathToFileURL(o.assert).href) : {};
  const env = { ...(fixtureMod?.UPGRADE_ENV ?? {}) };
  const source = custom ? { fixture: o.fixture } : o.snapshot === 'L1' ? { fixture: 'legacyBet2026_10' } : { archive: o.l2 };
  const discovered = (await harnessMigrations(o.modules)).map((m) => ({ name: m.name, module: m.module }));
  const wanted = (row) => o.rows.includes(row);
  const singleRow = custom ? hooks.SINGLE_ROW ?? 'U1' : o.snapshot === 'L1' ? 'U1' : 'U2';
  const multiRow = custom ? hooks.MULTI_ROW ?? 'U3' : 'U3';
  // Every harness call of this child carries the snapshot's environment.
  // A multi-mode pass runs in a fresh process started with TENANCY_MODE=multi: Mongoose compiles
  // a schema's indexes once per process, and a process that compiled User for single mode
  // rebuilds the global identity uniques on every connect (an upgraded install restarts in multi
  // mode, docs/product/02-yapilandirma.md). Single-mode passes run in this process.
  const upgrade = (opts) => (opts.mode === 'multi'
    ? inFreshProcess({ kind: 'upgrade', opts: { modules: o.modules, env, ...opts } }, { env })
    : runUpgrade({ modules: o.modules, env, ...opts }));
  const list = (opts) => (opts.mode === 'multi'
    ? inFreshProcess({ kind: 'list', opts: { modules: o.modules, env, ...opts } }, { env })
    : listMigrations({ modules: o.modules, env, ...opts }));

  const rowResult = (row) => {
    const r = { row, snapshot: o.snapshot, modules: o.modules, status: 'pass', checks: [], durationMs: 0, error: null, started: Date.now() };
    results.push(r);
    return r;
  };
  const finish = (r) => {
    r.durationMs = Date.now() - r.started;
    if (r.error || r.checks.some((c) => !c.ok)) r.status = 'fail';
    else if (r.checks.length && r.checks.every((c) => c.skipped)) r.status = 'skipped';
  };
  const guarded = async (row, fn) => {
    const r = rowResult(row);
    try { await fn(r); } catch (err) { r.error = err?.stack || String(err); }
    finish(r);
    return r;
  };
  const upgradeChecks = (report, label) => [
    { name: `${label}:no-error`, ok: report.error === null, detail: report.error ?? 'none' },
    { name: `${label}:no-E11000`, ok: !/E11000/.test(report.error ?? ''), detail: 'no duplicate-key error during the upgrade' },
    ...report.assertions.map((a) => ({ ...a, name: `${label}:${a.name}` })),
  ];
  const recordedNames = async (uri) => {
    const client = new MongoClient(await resolveSafeTestUri(uri, process.env));
    await client.connect();
    try { return (await client.db().collection('migrations').find({}).project({ name: 1 }).toArray()).map((m) => m.name); }
    finally { await client.close(); }
  };

  // ---- A: the uninterrupted upgrade (single, then multi), the reference for U6/U6b/U7/U3 ----
  const A = dbUri('a');
  // `since` of every end-state hash compared with this reference. One shared value: a legacy date
  // after it (an event's future `startTime`) becomes a placeholder on both sides, and every write
  // of a later run is after it too. A per-run `since` turned legacy dates between the two runs'
  // starts into a placeholder on one side only (U6 failed on L2 depending on the clock).
  const t0 = Date.now();
  const single = await upgrade({ ...source, targetUri: A, hashes: { since: t0 }, listBefore: true });
  const afterSingleList = await list({ targetUri: A, mode: 'single' });
  const recordedAfterSingle = await recordedNames(A);
  const singleApplied = single.single?.applied?.length ?? 0;

  if (wanted(singleRow)) {
    await guarded(singleRow, async (r) => {
      r.checks.push(...expect.checkDesignCoversCore(discovered));
      r.checks.push(...upgradeChecks(single, 'single'));
      r.checks.push(...expect.checkPass(single.single, {
        mode: 'single', discovered, recordedBefore: single.listed?.single?.applied?.map((m) => m.name) ?? [], label: 'single',
      }));
      r.evidence = {
        recordedBefore: single.listed?.single?.applied?.length ?? 0,
        applied: single.single?.applied?.map((m) => m.name),
        deferred: single.single?.deferred?.map((m) => m.name),
      };
    });
  }

  // U6b: the complete upgrade again changes nothing.
  if (wanted('U6b')) {
    await guarded('U6b', async (r) => {
      const again = await upgrade({ targetUri: A, skipRestore: true, hashes: { since: t0 }, skipAssertions: true });
      r.checks.push({ name: 'second-run:no-error', ok: again.error === null, detail: again.error ?? 'none' });
      r.checks.push({ name: 'second-run:nothing-applied', ok: again.single?.applied?.length === 0, detail: `${again.single?.applied?.length} applied, ${again.single?.skipped} skipped` });
      r.checks.push(idem.checkSameState('second-run:same-end-state', single.state, again.state));
    });
  }

  // U7 (single pass): the list taken before predicts it, the list after matches the database.
  const u7 = wanted('U7') ? rowResult('U7') : null;
  if (u7) {
    try {
      const before = single.listed.single;
      u7.checks.push({
        name: 'single:listed-before-nothing-unknown', ok: before.unknown.length === 0, detail: `unknown [${before.unknown.join(', ')}]`,
      });
      u7.checks.push(...expect.checkReport(before, single.single, afterSingleList, { recorded: recordedAfterSingle, label: 'single' }));
      u7.evidence = { single: { before: summarise(before), after: summarise(afterSingleList) } };
    } catch (err) { u7.error = err?.stack || String(err); }
  }

  // U6 (single pass): interrupt after N, rerun, compare with A.
  const u6 = wanted('U6') ? rowResult('U6') : null;
  let playUri = null;
  if (u6) {
    try {
      const points = idem.interruptionPoints(singleApplied);
      u6.evidence = { single: { total: singleApplied, points } };
      if (!points.length) {
        u6.checks.push({ name: 'single:interruption', ok: true, skipped: true, detail: `${singleApplied} migration(s) applied in the single pass: nothing to interrupt half-way` });
      }
      for (const n of points) {
        const B = dbUri(`b${n}`);
        const half = await upgrade({ ...source, targetUri: B, stopAfter: n, skipAssertions: true });
        u6.checks.push({ name: `single:stop-after-${n}:interrupted`, ok: half.error === null && half.single?.interrupted === true && half.single?.applied?.length === n, detail: half.error ?? `interrupted after ${half.single?.applied?.length}` });
        const resumed = await upgrade({ targetUri: B, skipRestore: true, hashes: { since: t0 }, skipAssertions: true });
        u6.checks.push({ name: `single:stop-after-${n}:resumed`, ok: resumed.error === null && resumed.single?.applied?.length === singleApplied - n, detail: resumed.error ?? `${resumed.single?.applied?.length} applied on rerun, ${resumed.single?.skipped} skipped` });
        u6.checks.push(idem.checkSameState(`single:stop-after-${n}:same-end-state`, single.state, resumed.state));
        playUri = B;
      }
    } catch (err) { u6.error = err?.stack || String(err); }
  }

  // ---- A, multi switch (U3, U7 multi, U6 multi) ----
  const preMulti = single.state;
  const multi = await upgrade({ targetUri: A, skipRestore: true, mode: 'multi', hashes: { since: t0 }, listBefore: true });
  const afterMultiList = await list({ targetUri: A, mode: 'multi' });
  const recordedAfterMulti = await recordedNames(A);
  const multiApplied = multi.multi?.applied?.length ?? 0;

  if (wanted(multiRow)) {
    await guarded(multiRow, async (r) => {
      r.checks.push(...upgradeChecks(multi, 'multi'));
      r.checks.push(...expect.checkPass(multi.multi, { mode: 'multi', discovered, recordedBefore: recordedAfterSingle, label: 'multi' }));
      r.checks.push({
        name: 'multi:platform-bootstrap-ran-now',
        ok: (multi.multi?.applied ?? []).some((m) => m.name === 'platform-001-bootstrap') && !recordedAfterSingle.includes('platform-001-bootstrap'),
        detail: 'platform-001-bootstrap (0009) deferred in single mode, applied on the switch',
      });
      const userIdx = multi.state.indexes.users ?? [];
      const globals = userIdx.filter((i) => i.unique && Object.keys(i.key).length === 1 && USER_IDENTITY_FIELDS.has(Object.keys(i.key)[0]));
      r.checks.push({ name: 'multi:user-global-uniques-dropped', ok: globals.length === 0, detail: globals.length ? `still present: ${globals.map((i) => i.name).join(', ')}` : 'no single-field unique on a User identity' });
      const compounds = userIdx.filter((i) => i.unique && Object.keys(i.key)[0] === 'tenantId').map((i) => i.name);
      r.checks.push({ name: 'multi:user-tenant-compounds-present', ok: ['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId'].every((f) => compounds.includes(`tenant_${f}_uniq`)), detail: compounds.join(', ') });
      // Nothing else changes: documents of every collection outside the designed writes are
      // identical; indexes are only added (tenant compounds), never dropped, outside User's identity uniques.
      const changedDocs = [];
      const droppedIdx = [];
      for (const name of Object.keys(preMulti.counts)) {
        if (!(name in multi.state.counts)) { changedDocs.push(`${name} (collection gone)`); continue; }
        if (!MULTI_SWITCH_WRITES.has(name) && preMulti.documentHashes[name] !== multi.state.documentHashes[name]) changedDocs.push(name);
        const after = new Set((multi.state.indexes[name] ?? []).map((i) => i.name));
        for (const idx of preMulti.indexes[name] ?? []) {
          const single = idx.unique && Object.keys(idx.key).length === 1 ? Object.keys(idx.key)[0] : null;
          const identity = name === 'users' && single && USER_IDENTITY_FIELDS.has(single);
          const seedUnique = single && (SEED_UNIQUE_FIELDS_BY_COLLECTION[name] ?? []).includes(single);
          if (!after.has(idx.name) && !identity && !seedUnique) droppedIdx.push(`${name}.${idx.name}`);
        }
      }
      r.checks.push({ name: 'multi:nothing-else-changes:documents', ok: changedDocs.length === 0, detail: changedDocs.length ? `changed outside the designed writes: ${changedDocs.join(', ')}` : `documents unchanged outside ${[...MULTI_SWITCH_WRITES].join(', ')} and new collections` });
      r.checks.push({ name: 'multi:nothing-else-changes:indexes', ok: droppedIdx.length === 0, detail: droppedIdx.length ? `dropped: ${droppedIdx.join(', ')}` : 'no index dropped besides the User identity and seed-model global uniques' });
      r.evidence = {
        applied: multi.multi?.applied?.map((m) => m.name),
        deferred: multi.multi?.deferred?.map((m) => m.name),
        newCollections: Object.keys(multi.state.counts).filter((n) => !(n in preMulti.counts)),
      };
    });
  }

  if (u7) {
    try {
      u7.checks.push(...expect.checkReport(multi.listed.multi, multi.multi, afterMultiList, { recorded: recordedAfterMulti, label: 'multi' }));
      u7.evidence.multi = { before: summarise(multi.listed.multi), after: summarise(afterMultiList) };
    } catch (err) { u7.error = err?.stack || String(err); }
    finish(u7);
  }

  if (u6) {
    try {
      const points = idem.interruptionPoints(multiApplied);
      u6.evidence.multi = { total: multiApplied, points };
      for (const n of points) {
        const C = dbUri(`c${n}`);
        const first = await upgrade({ ...source, targetUri: C, skipAssertions: true });
        const half = await upgrade({ targetUri: C, skipRestore: true, mode: 'multi', stopAfter: n, skipAssertions: true });
        u6.checks.push({ name: `multi:stop-after-${n}:interrupted`, ok: first.error === null && half.error === null && half.multi?.interrupted === true, detail: first.error ?? half.error ?? `interrupted after ${half.multi?.applied?.length}` });
        const resumed = await upgrade({ targetUri: C, skipRestore: true, mode: 'multi', hashes: { since: t0 }, skipAssertions: true });
        u6.checks.push({ name: `multi:stop-after-${n}:resumed`, ok: resumed.error === null && resumed.multi?.applied?.length === multiApplied - n, detail: resumed.error ?? `${resumed.multi?.applied?.length} applied on rerun` });
        u6.checks.push(idem.checkSameState(`multi:stop-after-${n}:same-end-state`, multi.state, resumed.state));
      }
    } catch (err) { u6.error = err?.stack || String(err); }
    finish(u6);
  }

  // ---- Mutating checks on a separate, completely upgraded single-mode database ----
  const loginResult = custom ? null : results.find((r) => r.row === singleRow);
  if (custom) {
    await runCustomHooks({
      hooks, hookPath: o.assert, hookEnv: env, results, rowResult, finish, upgrade, list, source, dbUri, singleRow, multiRow, wanted,
      reference: { single, multi }, mongoose,
    });
  }
  if (loginResult) {
    try {
      if (!playUri) {
        playUri = dbUri('p');
        const p = await upgrade({ ...source, targetUri: playUri, hashes: { since: t0 }, skipAssertions: true });
        loginResult.checks.push(idem.checkSameState('play-db:same-end-state-as-reference', single.state, p.state));
      }
      await mongoose.connect(await resolveSafeTestUri(playUri, process.env));
      try {
        const accs = o.snapshot === 'L1' ? accounts.L1_ACCOUNTS : await accounts.sanitisedAccounts(mongoose.connection.db);
        loginResult.checks.push(...await withMode('single', () => accounts.checkLegacyLogins(accs)));
        if (o.snapshot === 'L2') {
          const { checkInhouseRounds } = await import('./assertions/inhouseRound.mjs');
          loginResult.checks.push(...await withMode('single', () => checkInhouseRounds({ db: mongoose.connection.db })));
        }
      } finally {
        await mongoose.disconnect();
      }
    } catch (err) { loginResult.error = err?.stack || String(err); }
    finish(loginResult);
  }

  // ---- U8: the previous release on the upgraded L2 database ----
  if (o.snapshot === 'L2' && wanted('U8') && o.rollback && o.modules !== 'none') {
    await guarded('U8', async (r) => {
      const { bootPreviousRelease } = await import('./rollback.mjs');
      const R = dbUri('r');
      const up = await upgrade({ ...source, targetUri: R, skipAssertions: true });
      r.checks.push({ name: 'upgraded-single', ok: up.error === null, detail: up.error ?? `${up.single.applied.length} applied, ${up.single.deferred.length} deferred` });
      const bootSingle = await bootPreviousRelease({ targetUri: R, ref: o.prevRef, mode: 'single' });
      r.checks.push({ name: 'previous-release-starts-on-single-upgraded-db', ok: bootSingle.ok, detail: bootSingle.ok ? `${bootSingle.version ?? bootSingle.commit.slice(0, 8)} served /api/health (db ${bootSingle.status?.db}); deps ${bootSingle.deps}` : `${bootSingle.reason}; log: ${bootSingle.logTail.slice(-6).join(' | ')}` });
      const toMulti = await upgrade({ targetUri: R, skipRestore: true, mode: 'multi', skipAssertions: true });
      r.checks.push({ name: 'upgraded-multi', ok: toMulti.error === null, detail: toMulti.error ?? `${toMulti.multi.applied.length} applied` });
      // Multi mode resolves the tenant from the Host header: ask as the default tenant's domain.
      const domainClient = new MongoClient(await resolveSafeTestUri(R, process.env));
      await domainClient.connect();
      let host = null;
      try {
        const db = domainClient.db();
        const tenant = await db.collection('tenants').findOne({ isDefault: true });
        host = (await db.collection('domains').findOne(tenant ? { tenantId: tenant._id } : {}))?.host ?? null;
      } finally { await domainClient.close(); }
      const bootMulti = await bootPreviousRelease({ targetUri: R, ref: o.prevRef, mode: 'multi', host });
      const oneWay = bootMulti.ok ? null : await oneWayStatement();
      r.checks.push({
        name: 'previous-release-after-multi-switch-starts-or-one-way-is-documented',
        ok: bootMulti.ok || Boolean(oneWay),
        detail: bootMulti.ok
          ? `${bootMulti.version ?? bootMulti.commit.slice(0, 8)} (multi) served /api/health (db ${bootMulti.status?.db})`
          : `did not start (${bootMulti.reason}); ${oneWay ? `one-way step documented: ${oneWay}` : 'no one-way statement in the release notes'}`,
      });
      r.evidence = { prevRef: o.prevRef, commit: bootSingle.commit, version: bootSingle.version, single: pick(bootSingle), multi: pick(bootMulti) };
    });
  }

  if (!o.keep) {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => {});
    const { resolveSafeTestUri } = await import('./guard.mjs');
    for (const uri of created) {
      const safe = await resolveSafeTestUri(uri, process.env);
      const client = new MongoClient(safe);
      try { await client.connect(); await client.db().dropDatabase(); } catch { /* best effort */ } finally { await client.close().catch(() => {}); }
    }
  }
  return results.map(({ started, ...r }) => r);
}

/**
 * A custom snapshot's own checks. Each hook gets `{ db, mongoose, report, upgrade, list, dbUri,
 * source, reference }` and returns `{ checks, evidence? }` (`extraRows`: an array of
 * `{ row, checks, evidence? }`):
 *   - `assertSingle` runs on a separate database upgraded in single mode (its row: `SINGLE_ROW`),
 *   - `assertMulti` on a separate database upgraded in single mode and switched to multi mode
 *     (its row: `MULTI_ROW`),
 *   - `extraRows` with no database of its own (it creates its databases through `dbUri`).
 * The reference database of the state comparisons is never handed to a hook.
 */
async function runCustomHooks({ hooks, hookPath, hookEnv, results, rowResult, finish, upgrade, list, source, dbUri, singleRow, multiRow, wanted, reference, mongoose }) {
  const into = (row) => results.find((r) => r.row === row) ?? rowResult(row);
  const apply = async (row, fn) => {
    const r = into(row);
    try {
      const out = await fn();
      r.checks.push(...(out?.checks ?? []));
      if (out?.evidence) r.evidence = { ...(r.evidence ?? {}), hook: out.evidence };
    } catch (err) { r.error = err?.stack || String(err); }
    finish(r);
  };
  const ctxFor = (report) => ({ db: mongoose.connection.db, mongoose, report, upgrade, list, dbUri, source, reference });
  if (hooks.assertSingle && wanted(singleRow)) {
    await apply(singleRow, async () => {
      const uri = dbUri('hs');
      const report = await upgrade({ ...source, targetUri: uri, keepConnection: true, skipAssertions: true });
      if (report.error) return { checks: [{ name: 'hook-db:upgrade', ok: false, detail: report.error }] };
      try { return await hooks.assertSingle(ctxFor(report)); } finally { await mongoose.disconnect(); }
    });
  }
  if (hooks.assertMulti && wanted(multiRow)) {
    await apply(multiRow, async () => {
      const uri = dbUri('hm');
      const first = await upgrade({ ...source, targetUri: uri, skipAssertions: true });
      if (first.error) return { checks: [{ name: 'hook-db:upgrade-single', ok: false, detail: first.error }] };
      const report = await upgrade({ targetUri: uri, skipRestore: true, mode: 'multi', skipAssertions: true });
      if (report.error) return { checks: [{ name: 'hook-db:upgrade-multi', ok: false, detail: report.error }] };
      return inFreshProcess({ kind: 'hook', assert: hookPath, fn: 'assertMulti', uri, report }, { env: hookEnv });
    });
  }
  if (hooks.extraRows) {
    let extra = [];
    try { extra = await hooks.extraRows({ mongoose, upgrade, list, dbUri, source, reference }); } catch (err) {
      const r = rowResult('*'); r.error = err?.stack || String(err); finish(r);
    }
    for (const { row, checks = [], evidence } of extra) {
      if (!wanted(row)) continue;
      const r = into(row);
      r.checks.push(...checks);
      if (evidence) r.evidence = { ...(r.evidence ?? {}), hook: evidence };
      finish(r);
    }
  }
}

function summarise(report) {
  return {
    applied: report.applied.length,
    pending: report.pending.map((m) => m.name),
    deferred: report.deferred.map((m) => `${m.name}: ${m.reason}`),
    beyondTarget: report.beyondTarget.length,
    unknown: report.unknown,
  };
}

function pick(boot) {
  return { ok: boot.ok, version: boot.version, mode: boot.mode, deps: boot.deps, status: boot.status ?? null, reason: boot.reason ?? null };
}

async function withMode(mode, fn) {
  const saved = process.env.TENANCY_MODE;
  process.env.TENANCY_MODE = mode;
  try { return await fn(); } finally {
    if (saved === undefined) delete process.env.TENANCY_MODE; else process.env.TENANCY_MODE = saved;
  }
}

/** A sentence in CHANGELOG.md or the upgrade documentation saying the multi-mode switch is one-way. */
async function oneWayStatement() {
  const { readFileSync } = await import('node:fs');
  const root = path.resolve(HERE, '..', '..');
  for (const file of ['CHANGELOG.md', 'docs/product/01-kurulum.md', 'docs/product/02-yapilandirma.md']) {
    let text = '';
    try { text = readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    const hit = text.split('\n').find((line) => /one-way|tek yönlü/i.test(line) && /multi|çok mod|çok operatör/i.test(line));
    if (hit) return `${file}: ${hit.trim().slice(0, 160)}`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Parent
// ---------------------------------------------------------------------------------------------

/**
 * The suite runs on this checkout's isolated test instance: `TEST_MONGO_URI`, else the
 * `.test-mongo/env` that `scripts/test-env.sh up` writes at the repository root (so the suite
 * may be started from any directory). Outside CI, without one, it refuses to start instead of
 * using a local default server.
 */
function ensureIsolatedEndpoint() {
  if (!process.env.TEST_MONGO_URI) {
    try {
      const line = readFileSync(path.join(HERE, '..', '..', '.test-mongo', 'env'), 'utf8')
        .split('\n').find((l) => /^(export\s+)?TEST_MONGO_URI=/.test(l));
      if (line) process.env.TEST_MONGO_URI = line.replace(/^(export\s+)?TEST_MONGO_URI=/, '').trim();
    } catch { /* no isolated instance */ }
  }
  if (!process.env.TEST_MONGO_URI && !process.env.CI && !process.env.UPGRADE_TEST_MONGODB_URI) {
    throw new Error('no isolated test MongoDB: run `sh scripts/test-env.sh up` (or set TEST_MONGO_URI)');
  }
}

/**
 * Runs one harness operation in a fresh Node process started in multi mode and returns its
 * JSON result: `{ kind: 'upgrade', opts }`, `{ kind: 'list', opts }`, or
 * `{ kind: 'hook', assert, fn, uri, report }` (a custom snapshot's multi-mode checks).
 */
export function inFreshProcess(spec, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SELF, '--op', Buffer.from(JSON.stringify(spec)).toString('base64')], {
      env: {
        ...process.env,
        ...env,
        TENANCY_MODE: 'multi',
        TENANCY_ENFORCEMENT: 'enforce',
        JWT_STAFF_SECRET: process.env.JWT_STAFF_SECRET || randomBytes(32).toString('hex'),
        OPERATOR_SECRET_ENCRYPTION_KEY: process.env.OPERATOR_SECRET_ENCRYPTION_KEY || randomBytes(32).toString('hex'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('exit', (code) => {
      const text = Buffer.concat(out).toString('utf8');
      const line = text.split('\n').reverse().find((l) => l.startsWith(MARKER));
      if (!line) return reject(new Error(`operation ${spec.kind} exited ${code} without a result: ${Buffer.concat(err).toString('utf8').split('\n').slice(-8).join(' | ')}`));
      const res = JSON.parse(line.slice(MARKER.length));
      if (res.fatal) return reject(new Error(res.fatal));
      return resolve(res.value);
    });
  });
}

async function runOp(spec) {
  const { runUpgrade, listMigrations } = await import('./run.mjs');
  if (spec.kind === 'upgrade') return runUpgrade(spec.opts);
  if (spec.kind === 'list') return listMigrations(spec.opts);
  if (spec.kind === 'hook') {
    const { mongoose } = await import('./lib/serverDeps.mjs');
    const { resolveSafeTestUri } = await import('./guard.mjs');
    const hooks = await import(pathToFileURL(spec.assert).href);
    await mongoose.connect(await resolveSafeTestUri(spec.uri, process.env));
    try {
      return await hooks[spec.fn]({ db: mongoose.connection.db, mongoose, report: spec.report });
    } finally {
      await mongoose.disconnect();
    }
  }
  throw new Error(`unknown operation ${spec.kind}`);
}

function spawnChild(o, snapshot, modules) {
  return new Promise((resolve) => {
    const args = [SELF, '--child', '1', '--snapshot', snapshot, '--modules', modules, '--rows', o.rows.join(','), '--prev-ref', o.prevRef];
    if (snapshot === 'L2') args.push('--l2', o.l2);
    if (o.fixture) args.push('--fixture', o.fixture);
    if (o.assert) args.push('--assert', o.assert);
    if (!o.rollback) args.push('--no-rollback');
    if (o.keep) args.push('--keep');
    const env = {
      ...process.env,
      NODE_ENV: process.env.NODE_ENV === 'production' ? 'production' : 'test',
      JWT_SECRET: process.env.JWT_SECRET || randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || randomBytes(32).toString('hex'),
      JWT_STAFF_SECRET: process.env.JWT_STAFF_SECRET || randomBytes(32).toString('hex'),
      OPERATOR_SECRET_ENCRYPTION_KEY: process.env.OPERATOR_SECRET_ENCRYPTION_KEY || randomBytes(32).toString('hex'),
    };
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('exit', (code) => {
      const text = Buffer.concat(out).toString('utf8');
      const line = text.split('\n').reverse().find((l) => l.startsWith(MARKER));
      if (line) return resolve(JSON.parse(line.slice(MARKER.length)));
      const tail = (Buffer.concat(err).toString('utf8') + text).split('\n').filter(Boolean).slice(-15).join('\n');
      resolve([{ row: '*', snapshot, modules, status: 'fail', checks: [], durationMs: 0, error: `child exited ${code} without a result:\n${tail}` }]);
    });
  });
}

async function modulesInstalled() {
  const { harnessMigrations } = await import('./run.mjs');
  const keys = [...new Set((await harnessMigrations('installed')).filter((m) => m.module).map((m) => m.module))];
  return keys;
}

/** `process.exit` right after a large write to a pipe drops the rest of it: exit once it is flushed. */
function writeAndExit(text, code) {
  process.stdout.write(text, () => process.exit(code));
}

async function main() {
  const opIndex = process.argv.indexOf('--op');
  if (opIndex !== -1) {
    let payload;
    try { payload = { value: await runOp(JSON.parse(Buffer.from(process.argv[opIndex + 1], 'base64').toString('utf8'))) }; } catch (err) {
      payload = { fatal: err?.stack || String(err) };
    }
    return writeAndExit(`\n${MARKER}${JSON.stringify(payload)}\n`, 0);
  }
  const o = parseArgs(process.argv.slice(2));
  if (o.child) {
    let results;
    try { results = await runChild(o); } catch (err) {
      results = [{ row: '*', snapshot: o.snapshot, modules: o.modules, status: 'fail', checks: [], durationMs: 0, error: err?.stack || String(err) }];
    }
    return writeAndExit(`\n${MARKER}${JSON.stringify(results)}\n`, 0);
  }

  const started = Date.now();
  ensureIsolatedEndpoint();
  const installed = await modulesInstalled();
  const variants = (o.modules === 'both' ? ['none', 'installed'] : [o.modules]).filter((v) => v === 'none' || installed.length);
  const notes = [];
  if (o.modules !== 'none' && !installed.length) notes.push('no product module installed: the "installed" variant equals "none" and is not run');
  o.l2 = o.syntheticOnly ? null : findL2Archive(o.l2);
  if (o.l2 && !existsSync(o.l2)) { notes.push(`L2 archive not found at the given path`); o.l2 = null; }

  const rows = [];
  if (o.fixture) {
    const label = (await import(pathToFileURL(o.fixture).href)).SNAPSHOT_LABEL ?? path.basename(o.fixture, '.mjs');
    for (const modules of variants) rows.push(...await spawnChild(o, label, modules));
    return report(o, started, installed, variants, notes, rows, { [label]: path.basename(o.fixture) });
  }
  for (const modules of variants) rows.push(...await spawnChild(o, 'L1', modules));
  const l2Rows = o.rows.filter((r) => ['U2', 'U3', 'U6', 'U6b', 'U7', 'U8'].includes(r));
  if (o.l2) {
    for (const modules of variants) rows.push(...await spawnChild(o, 'L2', modules));
  } else {
    for (const row of l2Rows) {
      rows.push({
        row, snapshot: 'L2', modules: '-', status: o.requireL2 ? 'fail' : 'skipped', checks: [], durationMs: 0,
        error: o.requireL2 ? 'L2 archive required (--require-l2) but not found' : null,
        reason: o.syntheticOnly ? 'synthetic rows only' : 'no L2 archive (--l2, $UPGRADE_L2_ARCHIVE or $UPGRADE_FIXTURES_DIR/L2-*.archive)',
      });
    }
  }

  return report(o, started, installed, variants, notes, rows, {
    L1: 'fixtures/legacyBet2026_10.mjs (synthetic)', L2: o.l2 ? path.basename(o.l2) : null,
  });
}

function report(o, started, installed, variants, notes, rows, snapshots) {
  const summary = {
    ok: rows.length > 0 && rows.every((r) => r.status !== 'fail'),
    durationMs: Date.now() - started,
    modulesInstalled: installed,
    variants,
    snapshots,
    notes,
    counts: {
      pass: rows.filter((r) => r.status === 'pass').length,
      fail: rows.filter((r) => r.status === 'fail').length,
      skipped: rows.filter((r) => r.status === 'skipped').length,
      checks: rows.reduce((n, r) => n + r.checks.length, 0),
      failedChecks: rows.reduce((n, r) => n + r.checks.filter((c) => !c.ok).length, 0),
    },
    rows,
  };
  for (const r of rows) {
    const failed = r.checks.filter((c) => !c.ok);
    process.stderr.write(`[${r.status.toUpperCase().padEnd(7)}] ${r.row.padEnd(3)} ${r.snapshot} modules=${r.modules} ${r.checks.length} checks${failed.length ? `, ${failed.length} failed` : ''}${r.error ? ` error: ${r.error.split('\n')[0]}` : ''}${r.reason ? ` (${r.reason})` : ''}\n`);
    for (const c of failed) process.stderr.write(`          ✗ ${c.name}: ${c.detail}\n`);
  }
  const json = JSON.stringify(summary, null, 2);
  if (o.jsonOut) writeFileSync(o.jsonOut, json);
  writeAndExit(`${json}\n`, summary.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  await main();
}
