import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MongoClient } from 'mongodb';
import { isolateUri } from '../helpers/await-model-indexes.mjs';

import Domain from '../../src/models/Domain.js';
import Migration from '../../src/models/Migration.js';
import Role from '../../src/models/Role.js';
import RoleAssignment from '../../src/models/RoleAssignment.js';
import Setting from '../../src/models/Setting.js';
import StaffAccount from '../../src/models/StaffAccount.js';
import Tenant from '../../src/models/Tenant.js';
import User from '../../src/models/User.js';
import { runWithTenant } from '../../src/tenancy/context.js';
import { listTenantIndexes } from '../../src/tenancy/indexRegistry.js';

import {
  assertSafeTestUri,
  assertTestDatabaseUriFallback,
  UnsafeDatabaseError,
} from '../../../scripts/upgrade-harness/guard.mjs';
import { dumpDatabase } from '../../../scripts/upgrade-harness/lib/archive.mjs';
import { REPO_ROOT } from '../../../scripts/upgrade-harness/lib/serverDeps.mjs';
import {
  FIXED_TEST_PASSWORD,
  FIXED_TEST_PASSWORD_HASH,
} from '../../../scripts/upgrade-harness/lib/constants.mjs';
import {
  LEGACY_FIXTURE_CREDENTIALS,
  LEGACY_FIXTURE_IDS,
  seedLegacyBet2026_10ToUri,
} from '../../../scripts/upgrade-harness/fixtures/legacyBet2026_10.mjs';
import { restoreArchive } from '../../../scripts/upgrade-harness/restore.mjs';
import { runUpgrade } from '../../../scripts/upgrade-harness/run.mjs';
import {
  SanitiseVerificationError,
  sanitiseDatabase,
} from '../../../scripts/upgrade-harness/sanitise.mjs';
import { scanArchive, scanDatabase } from '../../../scripts/upgrade-harness/scan.mjs';
import { rewriteTestDatabaseUri } from '../../../scripts/lib/testDbGuard.mjs';
import { discoverMigrations } from '../../migrations/index.js';

// CORE's expectations are exact. Installed product modules (manifest `migrationsDir`) add their
// own migrations after CORE's, named `<moduleKey>:<file>`; this file does not know which modules
// are installed, so each of their migrations must be applied or deferred exactly once per pass.
const CORE_SINGLE_APPLIED = [
  '0001_baseline',
  '0003_rotate_seed_passwords',
  'tenancy-001-default-tenant',
  'tenancy-002-backfill-tenant-id',
  'tenancy-003-compound-indexes',
  'tenancy-004-staff-accounts',
  'tenancy-005-settings',
  'tenancy-007-compound-indexes-refresh',
  'tenancy-010-compound-indexes-tournaments',
  'tenancy-011-compound-indexes-module-rounds',
  'tenancy-012-compound-indexes-reward-forfeits',
  'finance-002-module-currency-map-all-modes',
  'tenancy-013-domain-host-normalise',
];
const CORE_MULTI_ONLY = [
  'platform-001-bootstrap',
  'tenancy-006-user-unique-per-tenant',
  'compliance-001-policies',
  'finance-001-module-currency-map',
  'tenancy-008-seed-unique-per-tenant',
  'tenancy-009-user-unique-reapply',
  'tenancy-014-settings-key-not-unique',
  'tenancy-015-audit-ttl-retention',
];
const MODULE_MIGRATIONS = (await discoverMigrations()).filter((m) => m.module).map((m) => m.name);
const isModule = (name) => MODULE_MIGRATIONS.includes(name);
const names = (list) => list.map((m) => m.name);
const coreOnly = (list) => names(list).filter((n) => !isModule(n));
const moduleOnly = (list) => names(list).filter(isModule);

/** Every installed module migration was either applied or deferred in this pass, once. */
function assertModulePass(pass, label) {
  const seen = [...moduleOnly(pass.applied), ...moduleOnly(pass.deferred)].sort();
  assert.deepEqual(seen, [...MODULE_MIGRATIONS].sort(), `${label}: every module migration applied or deferred once`);
}

// Local default endpoint, redirected to this checkout's isolated instance when
// scripts/test-env.sh runs one (TEST_MONGO_URI), exactly as the test preload does
// for Mongoose: raw MongoClient handles here must reach the same server.
const MONGO_BASE = 'mongodb://127.0.0.1:27017';
const createdUris = new Set();
const onTestServer = (uri) => rewriteTestDatabaseUri(uri, process.env.TEST_MONGO_URI);

function makeTestUri(shortName) {
  const uri = onTestServer(isolateUri(`${MONGO_BASE}/betzone_test_upg_${shortName}`));
  createdUris.add(uri);
  return uri;
}

const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vip90-upgrade-harness-test-'));

after(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => {});
  }
  const client = new MongoClient(onTestServer(`${MONGO_BASE}/admin`));
  await client.connect();
  try {
    for (const uri of createdUris) {
      const dbName = new URL(uri.replace(/^mongodb:\/\//, 'http://')).pathname.slice(1);
      if (dbName) await client.db(dbName).dropDatabase().catch(() => {});
    }
  } finally {
    await client.close().catch(() => {});
  }
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('guard.mjs — test database URI safety guard', () => {
  test('accepts loopback mongodb:// URIs whose database name contains test', async () => {
    const res1 = assertTestDatabaseUriFallback(
      'mongodb://127.0.0.1:27017/vip90_upgrade_test?replicaSet=rs0',
      { NODE_ENV: 'test' },
    );
    assert.equal(res1.dbName, 'vip90_upgrade_test');
    const res2 = await assertSafeTestUri('mongodb://localhost:27017/betzone_test_local', {
      NODE_ENV: 'development',
    });
    assert.ok(['fallback', 'shared'].includes(res2.guard));
  });

  test('refuses production NODE_ENV, non-loopback hosts, srv URIs, reserved DBs and non-test DBs', () => {
    assert.throws(
      () =>
        assertTestDatabaseUriFallback('mongodb://127.0.0.1:27017/vip90_upgrade_test', {
          NODE_ENV: 'production',
        }),
      UnsafeDatabaseError,
    );
    assert.throws(
      () =>
        assertTestDatabaseUriFallback('mongodb://db.example.com:27017/vip90_upgrade_test', {
          NODE_ENV: 'test',
        }),
      UnsafeDatabaseError,
    );
    assert.throws(
      () =>
        assertTestDatabaseUriFallback('mongodb+srv://127.0.0.1/vip90_upgrade_test', {
          NODE_ENV: 'test',
        }),
      UnsafeDatabaseError,
    );
    for (const badDb of ['', 'admin', 'local', 'config', 'vip90_staging', 'betzone_prod']) {
      assert.throws(
        () => assertTestDatabaseUriFallback(`mongodb://127.0.0.1:27017/${badDb}`, { NODE_ENV: 'test' }),
        UnsafeDatabaseError,
        `expected guard to reject database "${badDb}"`,
      );
    }
  });

  test('delegates to shared T0.1 guard when present and fails closed if export is missing', async () => {
    const validGuardFile = path.join(tmpDir, 'validSharedGuard.mjs');
    writeFileSync(
      validGuardFile,
      `export function assertTestDatabaseUri(uri) {
        if (!uri.includes('custom_shared_ok_test')) throw new Error('rejected by shared guard');
      }\n`,
    );
    const ok = await assertSafeTestUri(
      'mongodb://127.0.0.1:27017/custom_shared_ok_test',
      { NODE_ENV: 'test' },
      { sharedGuardPath: validGuardFile },
    );
    assert.equal(ok.guard, 'shared');
    await assert.rejects(
      () =>
        assertSafeTestUri(
          'mongodb://127.0.0.1:27017/other_test_db',
          { NODE_ENV: 'test' },
          { sharedGuardPath: validGuardFile },
        ),
      /rejected by shared guard/,
    );

    const brokenGuardFile = path.join(tmpDir, 'brokenSharedGuard.mjs');
    writeFileSync(brokenGuardFile, 'export const unrelated = 1;\n');
    await assert.rejects(
      () =>
        assertSafeTestUri(
          'mongodb://127.0.0.1:27017/vip90_upgrade_test',
          { NODE_ENV: 'test' },
          { sharedGuardPath: brokenGuardFile },
        ),
      UnsafeDatabaseError,
    );
  });
});

describe('U1, U6b, U6 and U3 — L1 legacy upgrade lifecycle', () => {
  const l1StagingUri = makeTestUri('l1_source');
  const u1Uri = makeTestUri('u1_lifecycle');
  const u6Uri = makeTestUri('u6_interrupt');
  const l1ArchivePath = path.join(tmpDir, 'l1-legacyBet2026_10.archive.gz');

  let seedInfo;
  let stateAfterU1 = null;
  let moduleAppliedSingle = [];
  let moduleDeferredSingle = [];
  let moduleAppliedMulti = [];
  let defaultTenantId = null;

  before(async () => {
    seedInfo = await seedLegacyBet2026_10ToUri(l1StagingUri);
    await dumpDatabase(l1StagingUri, l1ArchivePath);
  });

  test('U1: L1 -> current in single mode applies 0001-0008, defers 0009/0010, avoids E11000, and authenticates legacy admin + player', async () => {
    // Verify pre-upgrade archive restores a genuine pre-tenancy shape first.
    await restoreArchive(l1ArchivePath, u1Uri);
    const checkClient = new MongoClient(u1Uri);
    await checkClient.connect();
    try {
      const rawDb = checkClient.db();
      const preCollections = (await rawDb.listCollections().toArray()).map((c) => c.name);
      assert.equal(preCollections.includes('tenants'), false, 'no Tenant collection before upgrade');
      assert.equal(
        await rawDb.collection('users').countDocuments({ tenantId: { $exists: true } }),
        0,
        'no tenantId on legacy users before upgrade',
      );
      assert.equal(
        await rawDb.collection('settings').countDocuments({ scope: { $exists: true } }),
        0,
        'no scope on legacy settings before upgrade',
      );
    } finally {
      await checkClient.close();
    }

    const report = await runUpgrade({
      archive: l1ArchivePath,
      targetUri: u1Uri,
      keepConnection: true,
    });

    assert.equal(report.error, null, `unexpected upgrade error: ${report.error}`);
    assert.equal(report.ok, true, 'all default post-upgrade assertions pass');
    assert.deepEqual(coreOnly(report.single.applied), CORE_SINGLE_APPLIED);
    assert.deepEqual(
      coreOnly(report.single.deferred),
      CORE_MULTI_ONLY,
      '0009, 0010, 0011, 0012, 0014 and 0015 defer in single mode',
    );
    assertModulePass(report.single, 'U1 single');
    moduleAppliedSingle = moduleOnly(report.single.applied);
    moduleDeferredSingle = moduleOnly(report.single.deferred);
    stateAfterU1 = report.state;

    // Default tenant & domain backfill from legacy Brand
    const defaultTenant = await Tenant.findOne({ isDefault: true }).lean();
    assert.ok(defaultTenant, 'default tenant created by 0004');
    assert.equal(defaultTenant.key, 'default');
    defaultTenantId = defaultTenant._id;

    const primaryDomain = await Domain.findOne({ host: 'play.legacy.example.com' }).lean();
    assert.ok(primaryDomain, 'legacy brand domain backfilled into Domain');
    assert.equal(String(primaryDomain.tenantId), String(defaultTenantId));

    // 0003 rotated seed-flagged user passwords and bumped tokenVersion
    const rawSeed1 = await mongoose.connection.db
      .collection('users')
      .findOne({ _id: new mongoose.Types.ObjectId(LEGACY_FIXTURE_IDS.users.seed1) });
    assert.notEqual(rawSeed1.password, seedInfo.seedInitialHash, 'seed password rotated by 0003');
    assert.equal(rawSeed1.tokenVersion, 2, 'seed tokenVersion incremented');
    assert.equal(String(rawSeed1.tenantId), String(defaultTenantId), 'seed user stamped by G3');

    // Legacy roles kept their original _id without E11000 on name_1
    for (const [roleName, expectedId] of Object.entries(LEGACY_FIXTURE_IDS.roles)) {
      const matches = await Role.find({ name: roleName }).lean();
      assert.equal(matches.length, 1, `role ${roleName} exists exactly once`);
      assert.equal(String(matches[0]._id), expectedId, `legacy role ${roleName} kept its _id`);
    }
    for (const addedTemplate of ['platform_owner', 'tenant_owner', 'risk_analyst', 'partner_admin']) {
      assert.ok(await Role.exists({ name: addedTemplate }), `template ${addedTemplate} seeded`);
    }

    // In-house rounds, sessions, receipts and dedupe archive stamped with defaultTenantId
    for (const collName of [
      'casinorounds',
      'inhouseplaysessions',
      'inhousecallbackreceipts',
      'bets',
      'transactions',
      'transactions_dedupe_archive',
      'brands',
    ]) {
      const docs = await mongoose.connection.db.collection(collName).find({}).toArray();
      assert.ok(docs.length > 0, `${collName} has legacy documents`);
      for (const doc of docs) {
        assert.equal(
          String(doc.tenantId),
          String(defaultTenantId),
          `${collName}[${doc._id}] stamped with default tenantId`,
        );
      }
    }

    // G6 settings scoping
    const siteNameSetting = await Setting.findOne({ key: 'site.name' }).lean();
    assert.equal(siteNameSetting.scope, 'tenant');
    assert.equal(String(siteNameSetting.tenantId), String(defaultTenantId));

    const turnstileSetting = await Setting.findOne({ key: 'turnstile.siteKey' }).lean();
    assert.equal(turnstileSetting.scope, 'platform');
    assert.equal(turnstileSetting.tenantId, null);

    // Load & authenticate legacy super admin via BOTH User and StaffAccount model methods
    const adminUser = await runWithTenant(defaultTenantId, () =>
      User.findOne({ username: LEGACY_FIXTURE_CREDENTIALS.superAdminUsername }).select('+password'),
    );
    assert.ok(adminUser, 'legacy super admin loaded through User model');
    assert.equal(String(adminUser.tenantId), String(defaultTenantId));
    assert.ok(adminUser.staffMigratedAt, 'staffMigratedAt stamped by 0007');
    assert.equal(
      await adminUser.comparePassword(LEGACY_FIXTURE_CREDENTIALS.superAdminPassword),
      true,
      'User.comparePassword succeeds for legacy admin',
    );
    assert.equal(await adminUser.comparePassword('wrong-password'), false);
    assert.equal('password' in adminUser.toSafeObject(), false);

    const staffAccount = await StaffAccount.findById(adminUser._id).select('+password');
    assert.ok(staffAccount, 'StaffAccount created with identical _id');
    assert.equal(staffAccount.email, LEGACY_FIXTURE_CREDENTIALS.superAdminEmail);
    assert.equal(
      await staffAccount.comparePassword(LEGACY_FIXTURE_CREDENTIALS.superAdminPassword),
      true,
      'StaffAccount.comparePassword succeeds for migrated legacy admin',
    );
    assert.equal('password' in staffAccount.toSafeObject(), false);

    const adminAssignments = await RoleAssignment.find({ staffId: adminUser._id })
      .populate('roleId')
      .lean();
    assert.deepEqual(
      adminAssignments.map((a) => `${a.scopeType}:${a.roleId.name}`).sort(),
      ['platform:platform_owner', 'tenant:tenant_owner'],
    );

    const supportAssignments = await RoleAssignment.find({
      staffId: new mongoose.Types.ObjectId(LEGACY_FIXTURE_IDS.users.supportAdmin),
    })
      .populate('roleId')
      .lean();
    assert.deepEqual(
      supportAssignments.map((a) => `${a.scopeType}:${a.roleId.name}`),
      ['tenant:support'],
    );

    // Load & authenticate legacy player via User model methods
    const player = await runWithTenant(defaultTenantId, () =>
      User.findOne({ username: LEGACY_FIXTURE_CREDENTIALS.player1Username }).select('+password'),
    );
    assert.ok(player, 'legacy player loaded through User model');
    assert.equal(String(player.tenantId), String(defaultTenantId));
    assert.equal(player.balance, 1250.5);
    assert.equal(
      await player.comparePassword(LEGACY_FIXTURE_CREDENTIALS.player1Password),
      true,
      'User.comparePassword succeeds for legacy player',
    );
    assert.equal(await player.comparePassword('wrong-password'), false);
    assert.equal('password' in player.toSafeObject(), false);

    await mongoose.disconnect();
  });

  test('U6b: running the whole upgrade twice changes nothing (collection counts and index lists match)', async () => {
    const secondReport = await runUpgrade({
      targetUri: u1Uri,
      skipRestore: true,
    });

    assert.equal(secondReport.ok, true);
    assert.equal(secondReport.single.applied.length, 0, '0 migrations applied on second run');
    assert.equal(
      secondReport.single.skipped,
      CORE_SINGLE_APPLIED.length + moduleAppliedSingle.length,
      'every applied migration skipped',
    );
    assert.deepEqual(names(secondReport.single.deferred), [...CORE_MULTI_ONLY, ...moduleDeferredSingle]);
    assert.deepEqual(
      secondReport.state.counts,
      stateAfterU1.counts,
      'every collection document count is unchanged',
    );
    assert.deepEqual(
      secondReport.state.indexes,
      stateAfterU1.indexes,
      'every collection index list is unchanged',
    );
  });

  test('U6: interrupting half-way (stop after N migrations) then rerunning reaches identical end state with no duplicates', async () => {
    const halfReport = await runUpgrade({
      archive: l1ArchivePath,
      targetUri: u6Uri,
      stopAfter: 4,
      skipAssertions: true,
    });

    assert.equal(halfReport.error, null);
    assert.equal(halfReport.single.interrupted, true);
    assert.equal(halfReport.single.applied.length, 4);
    assert.deepEqual(
      halfReport.single.applied.map((m) => m.name),
      [
        '0001_baseline',
        '0003_rotate_seed_passwords',
        'tenancy-001-default-tenant',
        'tenancy-002-backfill-tenant-id',
      ],
    );
    assert.equal(
      halfReport.state.counts.staffaccounts ?? 0,
      0,
      '0007 has not run yet at interruption point',
    );

    const resumedReport = await runUpgrade({
      targetUri: u6Uri,
      skipRestore: true,
    });

    assert.equal(resumedReport.error, null);
    assert.equal(resumedReport.ok, true);
    assert.equal(resumedReport.single.interrupted, false);
    assert.equal(resumedReport.single.skipped, 4, 'first 4 migrations skipped on resume');
    assert.deepEqual(coreOnly(resumedReport.single.applied), CORE_SINGLE_APPLIED.slice(4));
    assert.deepEqual(moduleOnly(resumedReport.single.applied), moduleAppliedSingle);
    assert.deepEqual(
      resumedReport.state.counts,
      stateAfterU1.counts,
      'resumed upgrade has identical collection counts (no duplicates)',
    );
    assert.deepEqual(
      resumedReport.state.indexes,
      stateAfterU1.indexes,
      'resumed upgrade has identical index definitions',
    );
  });

  test('U3: switching to multi mode applies 0009/0010 and verifies tenant compound indexes', async () => {
    const multiReport = await runUpgrade({
      targetUri: u1Uri,
      mode: 'multi',
      skipRestore: true,
      keepConnection: true,
    });

    assert.equal(multiReport.error, null);
    assert.equal(multiReport.ok, true);
    assert.deepEqual(
      coreOnly(multiReport.multi.applied),
      CORE_MULTI_ONLY,
      'deferred 0009, 0010, 0011 and 0012 apply on switch to multi mode',
    );
    assert.equal(multiReport.multi.skipped, CORE_SINGLE_APPLIED.length + moduleAppliedSingle.length);
    assert.deepEqual(coreOnly(multiReport.multi.deferred), [], 'no CORE migration stays deferred in multi mode');
    // Module migrations deferred in single mode either apply now or keep deferring (their own
    // preconditions, e.g. configuration the synthetic L1 does not carry); none ran twice.
    assert.deepEqual(
      [...moduleOnly(multiReport.multi.applied), ...moduleOnly(multiReport.multi.deferred)].sort(),
      [...moduleDeferredSingle].sort(),
    );
    moduleAppliedMulti = moduleOnly(multiReport.multi.applied);

    const appliedNames = (await Migration.find({}).select('name').lean()).map((m) => m.name).sort();
    assert.equal(appliedNames.includes('platform-001-bootstrap'), true);

    const initFlag = await Setting.findOne({
      scope: 'platform',
      key: 'platform_initialized',
    }).lean();
    assert.ok(initFlag, 'platform_initialized setting written by 0009');
    assert.equal(initFlag.value, 'true');

    // Every registered compound tenant index exists on its collection.
    const registered = listTenantIndexes();
    assert.ok(registered.length > 0);
    const userIndexNames = new Set((multiReport.state.indexes.users ?? []).map((i) => i.name));
    assert.equal(userIndexNames.has('tenant_username_uniq'), true);
    assert.equal(userIndexNames.has('tenant_email_uniq'), true);
    assert.equal(userIndexNames.has('tenant_phone_uniq'), true);
    assert.equal(userIndexNames.has('tenant_walletAddress_uniq'), true);

    const settingIndexNames = new Set((multiReport.state.indexes.settings ?? []).map((i) => i.name));
    assert.equal(settingIndexNames.has('tenant_setting_scope_brand_key_uniq'), true);

    // D3: the replacements are active before legacy global uniques disappear.
    for (const field of ['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId']) {
      assert.equal(userIndexNames.has(`${field}_1`), false, `${field} global unique removed`);
      assert.equal(userIndexNames.has(`tenant_${field}_uniq`), true);
    }

    await mongoose.disconnect();
  });

  test('U3 (D3 / T2.1): upgraded multi install shares username/email across tenants and rejects same-tenant duplicates', async () => {
    // Model indexes are fixed at definition time. This process loaded User in
    // single mode for U1; reconnecting it would rebuild the single-mode uniques.
    // Restart in multi mode, just as an upgraded installation must do, and check
    // that autoIndex does not bring them back even when 0010 is already recorded.
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import { mongoose } from './scripts/upgrade-harness/lib/serverDeps.mjs';
      import User from './server/src/models/User.js';
      import { runWithTenant } from './server/src/tenancy/context.js';
      import { runUpgrade } from './scripts/upgrade-harness/run.mjs';
      import { LEGACY_FIXTURE_CREDENTIALS } from './scripts/upgrade-harness/fixtures/legacyBet2026_10.mjs';
      import { FIXED_TEST_PASSWORD } from './scripts/upgrade-harness/lib/constants.mjs';

      try {
        const report = await runUpgrade({ targetUri: process.argv[1], mode: 'multi', skipRestore: true, keepConnection: true });
        assert.equal(report.error, null);
        assert.equal(report.ok, true, JSON.stringify(report.assertions.filter(a => !a.ok)));
        assert.equal(report.multi.applied.length, 0, 'second multi run is idempotent');
        assert.equal(report.multi.skipped, Number(process.env.UPGRADE_EXPECT_MULTI_SKIPPED));
        const users = mongoose.connection.db.collection('users');
        const original = await users.findOne({ username: LEGACY_FIXTURE_CREDENTIALS.player1Username });
        const tenantId = new mongoose.Types.ObjectId();
        const shared = { username: original.username, email: original.email, password: FIXED_TEST_PASSWORD };
        await runWithTenant(tenantId, () => User.create(shared));
        assert.equal(await users.countDocuments({ username: original.username, email: original.email }), 2);
        for (const tid of [original.tenantId, tenantId]) {
          const found = await runWithTenant(tid, () => User.findOne({ username: original.username }));
          assert.equal(String(found.tenantId), String(tid));
        }
        await assert.rejects(
          runWithTenant(tenantId, () => User.create(shared)),
          error => error.code === 11000 && error.keyPattern.tenantId === 1,
        );
      } finally {
        await mongoose.disconnect();
      }
    `, u1Uri], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        TENANCY_MODE: 'multi',
        UPGRADE_EXPECT_MULTI_SKIPPED: String(
          CORE_SINGLE_APPLIED.length + CORE_MULTI_ONLY.length + moduleAppliedSingle.length + moduleAppliedMulti.length,
        ),
      },
    });
  });
});

describe('sanitise.mjs + scan.mjs + restore.mjs — PII and secret scrubbing', () => {
  const dirtyUri = makeTestUri('dirty_seed');
  const restoredCliUri = makeTestUri('restored_cli');
  const restoredDriverUri = makeTestUri('restored_driver');

  // Construct planted secrets dynamically so repo-level `scripts/leak-scan.mjs`
  // never sees literal off-domain emails, live-looking keys, or public IPs in git.
  const plantedEmail1 = ['real.customer.one', 'external-mail.org'].join('@');
  const plantedEmail2 = ['vip.whale', 'another-domain.net'].join('@');
  const plantedStaffEmail = ['ops.lead', 'corp-domain.org'].join('@');
  const plantedPhone1 = ['+90', '532', '4445566'].join('');
  const plantedPhone2 = ['+44', '207', '9460958'].join('');
  const plantedPublicIpv4 = ['185', '199', '108', '153'].join('.');
  const plantedIpv6 = ['2001', '0db8', '85a3', '0000', '0000', '8a2e', '0370', '7334'].join(':');
  const plantedApiKey = ['sk', 'live', '99887766554433221100aabbcc'].join('_');
  const plantedWebhookSecret = ['whsec', 'secretSigningValue1234567890abcdef'].join('_');
  const plantedJwt = [
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'eyJzdWIiOiI5OTg4NzciLCJyb2xlIjoiYWRtaW4ifQ',
    'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  ].join('.');
  const plantedHexPrivKey = '0x' + 'ab'.repeat(32);
  const plantedKmsArn = [
    'arn:aws:kms:eu-central-1:123456789012:key',
    '11112222-3333-4444-5555-666677778888',
  ].join('/');

  const tenantId = new mongoose.Types.ObjectId('670fa0000000000000000001');
  const user1Id = new mongoose.Types.ObjectId('670fa1000000000000000001');
  const user2Id = new mongoose.Types.ObjectId('670fa1000000000000000002');
  const staffId = new mongoose.Types.ObjectId('670fa2000000000000000001');
  const unknownDocId = new mongoose.Types.ObjectId('670fa3000000000000000001');
  const fixedCreatedAt = new Date('2026-09-01T10:15:30.000Z');
  const fixedUpdatedAt = new Date('2026-10-05T14:20:00.000Z');

  before(async () => {
    const realHash = await bcrypt.hash('CustomerRealSecret!99', 10);
    const argonHash = ['$argon2id$v=19$m=65536,t=3,p=4', 'c29tZXNhbHQxMjM0NTY', 'c29tZWhhc2gxMjM0NTY3ODkw'].join('$');

    const client = new MongoClient(dirtyUri);
    await client.connect();
    try {
      const db = client.db();
      await db.dropDatabase();

      const users = db.collection('users');
      await users.createIndex({ username: 1 }, { unique: true, name: 'username_1' });
      await users.createIndex({ email: 1 }, { unique: true, name: 'email_1' });
      await users.createIndex(
        { phone: 1 },
        { unique: true, partialFilterExpression: { phone: { $type: 'string' } }, name: 'phone_1' },
      );
      await users.insertMany([
        {
          _id: user1Id,
          tenantId,
          username: 'real_alice_91',
          email: plantedEmail1,
          password: realHash,
          role: 'user',
          balance: 875.25,
          bonusBalance: 25,
          isActive: true,
          phone: plantedPhone1,
          dateOfBirth: new Date('1991-06-15T00:00:00.000Z'),
          lastLoginIp: plantedPublicIpv4,
          deviceId: 'ios-idfv-9988-real-device',
          googleId: '104455667788990011223',
          googleEmail: plantedEmail1,
          googleName: 'Alice Realname',
          walletAddress: '0x71c7656ec7ab88b098defb751b7401b5f6d8976f',
          twoFactorEnabled: true,
          twoFactorSecret: 'JBSWY3DPEHPK3PXP',
          twoFactorBackupCodes: ['8844-2211', '9933-7744'],
          passwordResetToken: 'reset_hash_secret_998877665544332211',
          emailVerificationToken: 'verify_hash_secret_1122334455667788',
          createdAt: fixedCreatedAt,
          updatedAt: fixedUpdatedAt,
        },
        {
          _id: user2Id,
          tenantId,
          username: 'real_bob_84',
          email: plantedEmail2,
          password: argonHash,
          role: 'user',
          balance: 310,
          bonusBalance: 0,
          isActive: true,
          phone: plantedPhone2,
          lastLoginIp: plantedIpv6,
          googleId: '109988776655443322110',
          walletAddress: '0x88b098defb751b7401b5f6d8976f71c7656ec7ab',
          twoFactorEnabled: false,
          twoFactorSecret: null,
          twoFactorBackupCodes: null,
          createdAt: fixedCreatedAt,
          updatedAt: fixedUpdatedAt,
        },
      ]);

      await db.collection('staffaccounts').insertOne({
        _id: staffId,
        email: plantedStaffEmail,
        username: 'ops_lead_real',
        password: realHash,
        status: 'active',
        twoFactor: {
          enabled: true,
          secretEnc: 'enc:v1:dGVzdGl2MTIzNDU2.dGVzdHRhZzEyMzQ1Ng==.Y2lwaGVydGV4dDEyMzQ1Ng==',
          backupCodesHash: ['abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'],
        },
        lastLoginIp: plantedPublicIpv4,
        createdAt: fixedCreatedAt,
        updatedAt: fixedUpdatedAt,
      });

      await db.collection('settings').insertMany([
        {
          _id: new mongoose.Types.ObjectId('670fa4000000000000000001'),
          scope: 'tenant',
          tenantId,
          key: 'slikair.apiKey',
          value: plantedApiKey,
          createdAt: fixedCreatedAt,
          updatedAt: fixedUpdatedAt,
        },
        {
          _id: new mongoose.Types.ObjectId('670fa4000000000000000002'),
          scope: 'platform',
          tenantId: null,
          key: 'kms.masterKeyArn',
          value: plantedKmsArn,
          createdAt: fixedCreatedAt,
          updatedAt: fixedUpdatedAt,
        },
        {
          _id: new mongoose.Types.ObjectId('670fa4000000000000000003'),
          scope: 'tenant',
          tenantId,
          key: 'deposit.minAmount',
          value: '50',
          createdAt: fixedCreatedAt,
          updatedAt: fixedUpdatedAt,
        },
      ]);

      await db.collection('operators').insertOne({
        _id: new mongoose.Types.ObjectId('670fa5000000000000000001'),
        operatorKey: 'partner_op',
        status: 'active',
        apiKeySecretHash: realHash,
        hotWalletPrivateKey: plantedHexPrivKey,
        sessionJwt: plantedJwt,
        ipAllowlist: [plantedPublicIpv4],
        createdAt: fixedCreatedAt,
      });

      const kyc = db.collection('kycdocuments');
      await kyc.createIndex({ userId: 1, status: 1 }, { name: 'userId_1_status_1' });
      await kyc.insertOne({
        _id: new mongoose.Types.ObjectId('670fa6000000000000000001'),
        tenantId,
        userId: user1Id,
        documentType: 'passport',
        fileName: 'alice_passport_scan.jpg',
        fileSize: 204800,
        mimeType: 'image/jpeg',
        storageKey: 'kyc/alice_passport_scan.jpg',
        status: 'approved',
        createdAt: fixedCreatedAt,
      });

      await db.collection('tickets').insertOne({
        _id: new mongoose.Types.ObjectId('670fa7000000000000000001'),
        tenantId,
        userId: user1Id,
        subject: `Withdrawal help for ${plantedEmail1}`,
        status: 'open',
        messages: [
          {
            _id: new mongoose.Types.ObjectId('670fa7000000000000000002'),
            senderId: user1Id,
            senderRole: 'player',
            text: `Call me on ${plantedPhone1} please`,
            createdAt: fixedCreatedAt,
            updatedAt: fixedCreatedAt,
          },
        ],
        createdAt: fixedCreatedAt,
        updatedAt: fixedUpdatedAt,
      });

      await db.collection('chatmessages').insertOne({
        _id: new mongoose.Types.ObjectId('670fa8000000000000000001'),
        tenantId,
        roomId: new mongoose.Types.ObjectId('670fa8000000000000000099'),
        userId: user1Id,
        message: `My email is ${plantedEmail1} and IP ${plantedPublicIpv4}`,
        originalMessage: `Old msg ${plantedPhone1}`,
        type: 'text',
        createdAt: fixedCreatedAt,
        updatedAt: fixedUpdatedAt,
      });

      await db.collection('cryptodeposits').insertOne({
        _id: new mongoose.Types.ObjectId('670fa8500000000000000001'),
        tenantId,
        userId: user1Id,
        txHash: '0x' + 'ef'.repeat(32),
        fromAddress: '0x1111222233334444555566667777888899990000',
        toAddress: '0x9999888877776666555544443333222211110000',
        usdtAmount: 250,
        creditedTRY: 8750,
        currency: 'TRY',
        status: 'credited',
        createdAt: fixedCreatedAt,
        updatedAt: fixedUpdatedAt,
      });

      await db.collection('loginattempts').insertOne({
        _id: new mongoose.Types.ObjectId('670fa9000000000000000001'),
        tenantId,
        userId: user1Id,
        username: 'real_alice_91',
        ip: plantedIpv6,
        userAgent: 'Mozilla/5.0 RealBrowser',
        success: true,
        createdAt: fixedCreatedAt,
      });

      // Unknown collection with custom index, monetary amount, status and planted secrets
      const unknownColl = db.collection('vendor_webhook_payloads');
      await unknownColl.createIndex({ eventCode: 1 }, { name: 'eventCode_1' });
      await unknownColl.insertOne({
        _id: unknownDocId,
        tenantId,
        eventCode: 'payout.settled',
        amount: 500,
        status: 'settled',
        signingSecret: plantedWebhookSecret,
        nested: {
          rawAuthJwt: plantedJwt,
          callbackKey: plantedApiKey,
          customerIp: plantedPublicIpv4,
          retryCount: 2,
        },
        createdAt: fixedCreatedAt,
      });
    } finally {
      await client.close();
    }
  });

  test('scan.mjs detects every planted secret and PII category on the unsanitised DB', async () => {
    const scanRes = await scanDatabase(dirtyUri);
    assert.equal(scanRes.clean, false, 'dirty database must fail scan');

    const categories = new Set(scanRes.findings.map((f) => f.category));
    for (const expected of [
      'email',
      'phone',
      'password_hash',
      'jwt',
      'private_key',
      'api_key',
      'ip_address',
      'kms_arn',
      'kyc_document',
    ]) {
      assert.equal(
        categories.has(expected),
        true,
        `expected scan findings to include category "${expected}" (got: ${[...categories].join(', ')})`,
      );
    }
  });

  test('sanitise.mjs produces a clean archive (CLI/auto backend) that passes scan and preserves structure/uniqueness', async () => {
    const outArchive = path.join(tmpDir, 'sanitised-cli.archive.gz');
    const sanRes = await sanitiseDatabase(dirtyUri, outArchive);
    assert.equal(sanRes.scan.clean, true);
    assert.equal(existsSync(outArchive), true);

    const archiveScan = await scanArchive(outArchive);
    assert.equal(archiveScan.clean, true, 'sanitised archive passes scan.mjs');
    assert.equal(archiveScan.findings.length, 0);

    await restoreArchive(outArchive, restoredCliUri);
    const dbScan = await scanDatabase(restoredCliUri);
    assert.equal(dbScan.clean, true, 'restored database passes scan.mjs');

    await mongoose.connect(restoredCliUri);
    try {
      const db = mongoose.connection.db;

      // Users: _id, tenantId, timestamps, balances & uniqueness preserved; PII/tokens scrubbed
      const u1 = await runWithTenant(tenantId, () => User.findById(user1Id).select('+password'));
      const u2 = await runWithTenant(tenantId, () => User.findById(user2Id).select('+password'));
      assert.ok(u1 && u2);
      assert.equal(String(u1.tenantId), String(tenantId));
      assert.equal(u1.balance, 875.25);
      assert.equal(u1.bonusBalance, 25);
      assert.equal(u1.createdAt.toISOString(), fixedCreatedAt.toISOString());
      assert.ok(u1.email.endsWith('@sanitised.example.com'));
      assert.ok(u2.email.endsWith('@sanitised.example.com'));
      assert.notEqual(u1.email, u2.email, 'unique emails remain distinct');
      assert.notEqual(u1.username, u2.username, 'unique usernames remain distinct');
      assert.notEqual(u1.phone, u2.phone, 'unique phones remain distinct');
      assert.notEqual(u1.walletAddress, u2.walletAddress, 'unique wallets remain distinct');
      assert.notEqual(u1.googleId, u2.googleId, 'unique googleIds remain distinct');
      assert.equal(u1.password, FIXED_TEST_PASSWORD_HASH);
      assert.equal(u2.password, FIXED_TEST_PASSWORD_HASH);
      assert.equal(await u1.comparePassword(FIXED_TEST_PASSWORD), true);
      assert.equal(u1.lastLoginIp, null);
      assert.equal(u2.lastLoginIp, null);
      assert.equal(u1.twoFactorEnabled, false);
      assert.equal(rawField(await db.collection('users').findOne({ _id: user1Id }), 'twoFactorSecret'), null);
      assert.equal(rawField(await db.collection('users').findOne({ _id: user1Id }), 'passwordResetToken'), null);

      // KYC documents removed while preserving collection index definitions
      assert.equal(await db.collection('kycdocuments').countDocuments({}), 0);
      const kycIndexes = await db.collection('kycdocuments').listIndexes().toArray();
      assert.ok(kycIndexes.some((i) => i.name === 'userId_1_status_1'));

      // Settings: secrets cleared, numeric non-secret values preserved
      const apiKeySetting = await db.collection('settings').findOne({ key: 'slikair.apiKey' });
      assert.equal(apiKeySetting.value, '');
      const minDepSetting = await db.collection('settings').findOne({ key: 'deposit.minAmount' });
      assert.equal(minDepSetting.value, '50');

      // Tickets & chat messages replaced
      const ticket = await db.collection('tickets').findOne({});
      assert.equal(ticket.subject, '[redacted ticket subject]');
      assert.equal(ticket.messages[0].text, '[redacted ticket message]');
      const chat = await db.collection('chatmessages').findOne({});
      assert.equal(chat.message, '[redacted chat message]');

      // Login attempts IP nulled
      const login = await db.collection('loginattempts').findOne({});
      assert.equal(login.ip, null);

      // Unknown collection: _id, tenantId, amount, status, timestamps and index kept; secrets dropped
      const unknownDoc = await db.collection('vendor_webhook_payloads').findOne({ _id: unknownDocId });
      assert.ok(unknownDoc);
      assert.equal(String(unknownDoc.tenantId), String(tenantId));
      assert.equal(unknownDoc.amount, 500);
      assert.equal(unknownDoc.status, 'settled');
      assert.equal(unknownDoc.nested.retryCount, 2);
      assert.equal(unknownDoc.signingSecret, null);
      assert.equal(unknownDoc.nested.rawAuthJwt, '');
      assert.equal(unknownDoc.nested.callbackKey, '');
      assert.equal(unknownDoc.nested.customerIp, null);
      const unknownIdx = await db.collection('vendor_webhook_payloads').listIndexes().toArray();
      assert.ok(unknownIdx.some((i) => i.name === 'eventCode_1'));
    } finally {
      await mongoose.disconnect();
    }
  });

  test('driver fallback (`backend: "driver"`) also sanitises, scans and restores with indexes intact', async () => {
    const driverArchive = path.join(tmpDir, 'sanitised-driver.ejson.gz');
    const sanRes = await sanitiseDatabase(dirtyUri, driverArchive, { backend: 'driver' });
    assert.equal(sanRes.backend, 'driver');
    assert.equal(sanRes.scan.clean, true);

    const restoreRes = await restoreArchive(driverArchive, restoredDriverUri, { backend: 'driver' });
    assert.equal(restoreRes.backend, 'driver');

    const dbScan = await scanDatabase(restoredDriverUri);
    assert.equal(dbScan.clean, true);

    const client = new MongoClient(restoredDriverUri);
    await client.connect();
    try {
      const userIndexes = await client.db().collection('users').listIndexes().toArray();
      assert.ok(userIndexes.some((i) => i.name === 'phone_1' && i.partialFilterExpression));
    } finally {
      await client.close();
    }
  });

  test('sanitise.mjs refuses to write outArchive when end-of-run scan fails', async () => {
    const refusedArchive = path.join(tmpDir, 'must-not-exist.archive.gz');
    await assert.rejects(
      () =>
        sanitiseDatabase(dirtyUri, refusedArchive, {
          backend: 'driver',
          scanFn: async () => ({
            clean: false,
            findings: [{ category: 'api_key', location: 'synthetic', detail: 'forced failure' }],
          }),
        }),
      SanitiseVerificationError,
    );
    assert.equal(existsSync(refusedArchive), false, 'refused archive was never written');
  });
});

function rawField(doc, key) {
  return doc ? doc[key] : undefined;
}
