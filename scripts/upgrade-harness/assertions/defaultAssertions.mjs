/**
 * Default post-upgrade assertions executed by `run.mjs`.
 *
 * Verifies tenant backfill completeness, registered compound tenant indexes,
 * admin -> StaffAccount parity, setting scoping, migration record state, bare Domain hosts,
 * the settings `key_1` uniqueness per mode and the audit TTL against the configured retention.
 */
import { listTenantIndexes } from '../../../server/src/tenancy/indexRegistry.js';
import { loadAllModels } from '../../../server/src/tenancy/indexBuilder.js';
import { getTenantModel, listTenantModelNames } from '../../../server/src/tenancy/models.js';
import { DOMAIN_HOST_RE } from '../../../server/src/tenancy/domainHost.js';
import { AUDIT_TTL_COLLECTIONS, AUDIT_TTL_KEY, auditTtlSeconds } from '../../../server/src/config/auditRetention.js';

/**
 * @param {{ db: import('mongodb').Db, mode: 'single'|'multi' }} ctx
 * @returns {Promise<Array<{ name: string, ok: boolean, detail: string }>>}
 */
export async function runDefaultAssertions({ db, mode }) {
  await loadAllModels();
  const checks = [];
  const record = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

  const migrations = await db.collection('migrations').find({}).toArray();
  const appliedNames = new Set(migrations.map((m) => m.name));

  for (const expected of [
    '0001_baseline',
    '0003_rotate_seed_passwords',
    'tenancy-001-default-tenant',
    'tenancy-002-backfill-tenant-id',
    'tenancy-003-compound-indexes',
    'tenancy-004-staff-accounts',
    'tenancy-005-settings',
  ]) {
    record(
      `migration:${expected}`,
      appliedNames.has(expected),
      appliedNames.has(expected) ? 'applied' : 'missing from migrations collection',
    );
  }

  if (mode === 'single') {
    record(
      'migration:platform-001-bootstrap:deferred',
      !appliedNames.has('platform-001-bootstrap'),
      !appliedNames.has('platform-001-bootstrap')
        ? 'deferred in single mode as expected'
        : 'unexpectedly recorded in single mode',
    );
  } else {
    record(
      'migration:platform-001-bootstrap:applied',
      appliedNames.has('platform-001-bootstrap'),
      appliedNames.has('platform-001-bootstrap')
        ? 'applied in multi mode'
        : 'missing in multi mode',
    );
  }

  const identityMigration = 'tenancy-006-user-unique-per-tenant';
  record(
    `migration:${identityMigration}:${mode === 'multi' ? 'applied' : 'deferred'}`,
    appliedNames.has(identityMigration) === (mode === 'multi'),
    mode === 'multi' ? 'required in multi mode' : 'must remain pending in single mode',
  );
  const userIndexes = await db.collection('users').listIndexes().toArray();
  const identityFields = new Set(['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId', 'palaceUserCode']);
  if (mode === 'multi') {
    record(
      'tenancy:user-global-identity-uniques-removed',
      !userIndexes.some(i => i.unique && Object.keys(i.key).length === 1 && identityFields.has(Object.keys(i.key)[0])),
      'only tenant compounds enforce User identity uniqueness',
    );
  }

  const defaultTenants = await db.collection('tenants').find({ isDefault: true }).toArray();
  record(
    'tenant:default-exists',
    defaultTenants.length === 1,
    `found ${defaultTenants.length} default tenant(s)`,
  );

  // Every existing tenant-owned collection (except documented nullable platform rows)
  // must have zero unassigned documents after G3 backfill.
  const existingColls = new Set((await db.listCollections().toArray()).map((c) => c.name));
  const nullableTenantModels = new Set(['RiskRule', 'AuditLog', 'AdminAction']);
  let unassignedTotal = 0;
  const unassignedDetails = [];

  for (const modelName of listTenantModelNames()) {
    if (nullableTenantModels.has(modelName)) continue;
    const collName = getTenantModel(modelName).collection.collectionName;
    if (!existingColls.has(collName)) continue;
    const count = await db
      .collection(collName)
      .countDocuments({ $or: [{ tenantId: null }, { tenantId: { $exists: false } }] });
    if (count > 0) {
      unassignedTotal += count;
      unassignedDetails.push(`${collName}:${count}`);
    }
  }
  record(
    'tenancy:backfill-complete',
    unassignedTotal === 0,
    unassignedTotal === 0
      ? '0 unassigned documents across tenant collections'
      : `unassigned documents remaining: ${unassignedDetails.join(', ')}`,
  );

  // Every registered compound tenant index must exist on its collection.
  const missingIndexes = [];
  const byModel = new Map();
  for (const entry of listTenantIndexes()) {
    const arr = byModel.get(entry.modelName) ?? [];
    arr.push(entry);
    byModel.set(entry.modelName, arr);
  }
  for (const [modelName, specs] of byModel) {
    let collName;
    try {
      collName = getTenantModel(modelName).collection.collectionName;
    } catch {
      collName = db.collection(modelName.toLowerCase() + 's').collectionName;
      if (modelName === 'Setting') collName = 'settings';
    }
    const idxList = existingColls.has(collName)
      ? await db.collection(collName).listIndexes().toArray()
      : [];
    const names = new Set(idxList.map((i) => i.name));
    const keys = new Set(idxList.map((i) => JSON.stringify(i.key)));
    for (const spec of specs) {
      if (!names.has(spec.options.name) && !keys.has(JSON.stringify(spec.keys))) {
        missingIndexes.push(`${collName}.${spec.options.name}`);
      }
    }
  }
  record(
    'tenancy:compound-indexes-present',
    missingIndexes.length === 0,
    missingIndexes.length === 0
      ? `all ${listTenantIndexes().length} registered compound indexes present`
      : `missing compound indexes: ${missingIndexes.join(', ')}`,
  );

  // Every legacy admin User must have a matching StaffAccount with identical _id.
  if (existingColls.has('users')) {
    const admins = await db.collection('users').find({ role: 'admin' }).toArray();
    let missingStaff = 0;
    for (const admin of admins) {
      const staff = await db.collection('staffaccounts').findOne({ _id: admin._id });
      if (!staff || !admin.staffMigratedAt) missingStaff += 1;
    }
    record(
      'tenancy:staff-accounts-migrated',
      missingStaff === 0,
      missingStaff === 0
        ? `${admins.length} admin account(s) matched in staffaccounts`
        : `${missingStaff} admin account(s) missing StaffAccount or staffMigratedAt`,
    );
  }

  // Every Setting row must carry an explicit scope.
  if (existingColls.has('settings')) {
    const unscopedSettings = await db
      .collection('settings')
      .countDocuments({ $or: [{ scope: { $exists: false } }, { scope: null }] });
    record(
      'tenancy:settings-scoped',
      unscopedSettings === 0,
      unscopedSettings === 0
        ? 'all settings carry scope'
        : `${unscopedSettings} setting row(s) missing scope`,
    );

    // A legacy global unique key_1 stays in single mode (by design) and is gone in multi mode
    // (tenancy-014), where only the per-tenant compound unique holds.
    const settingIndexes = await db.collection('settings').listIndexes().toArray();
    const globalUnique = settingIndexes.filter((i) => JSON.stringify(i.key) === '{"key":1}' && i.unique);
    const compound = settingIndexes.some((i) => i.name === 'tenant_setting_scope_brand_key_uniq' && i.unique);
    if (mode === 'multi') {
      record('tenancy:settings-key-not-globally-unique', globalUnique.length === 0 && compound,
        globalUnique.length ? `still unique: ${globalUnique.map((i) => i.name).join(', ')}` : `per-tenant unique ${compound ? 'present' : 'MISSING'}, no global unique on key`);
    } else {
      record('tenancy:settings-key-unique-in-single', globalUnique.length === 1 && compound,
        `${globalUnique.length} global unique on key, per-tenant unique ${compound ? 'present' : 'MISSING'}`);
    }
  }

  // Domain hosts are bare host names: tenant resolution matches req.hostname, which has no port.
  if (existingColls.has('domains')) {
    const bad = (await db.collection('domains').find({}, { projection: { host: 1 } }).toArray())
      .filter((d) => !DOMAIN_HOST_RE.test(String(d.host)));
    record('tenancy:domain-hosts-bare', bad.length === 0,
      bad.length ? `not bare: ${bad.map((d) => d.host).join(', ')}` : 'every Domain host is a bare host name');
  }

  // Audit TTL = the configured retention for this pass's mode (tenancy-015-audit-ttl-retention / boot alignment).
  const target = auditTtlSeconds({ ...process.env, TENANCY_MODE: mode });
  for (const name of AUDIT_TTL_COLLECTIONS) {
    if (!existingColls.has(name)) continue;
    const idx = (await db.collection(name).listIndexes().toArray())
      .find((i) => JSON.stringify(i.key) === JSON.stringify(AUDIT_TTL_KEY) && typeof i.expireAfterSeconds === 'number');
    record(`audit:${name}-ttl-matches-retention`, idx?.expireAfterSeconds === target,
      `TTL ${idx ? idx.expireAfterSeconds / 86400 : 'none'} day(s), configured ${target / 86400}`);
  }

  return checks;
}

export default runDefaultAssertions;
