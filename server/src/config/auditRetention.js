/**
 * Audit log retention (`AuditLog`, `AdminAction` TTL on `createdAt`), one formula for the models, the
 * `tenancy-015-audit-ttl-retention` migration and the boot alignment.
 *
 * - multi mode: `AUDIT_RETENTION_DAYS`, never below 1825 days (five years, K24); 1825 when unset.
 * - single mode: `AUDIT_RETENTION_DAYS`; 365 days when unset (the historical default).
 *
 * MongoDB keeps a TTL index's `expireAfterSeconds` from when the index was built: a model whose declared
 * retention changed only logs "Index build failed" at boot and the old TTL keeps deleting. `alignAuditTtlIndexes`
 * changes the live TTL with `collMod` instead. It always lengthens; it shortens only when `AUDIT_RETENTION_DAYS`
 * is set explicitly (an operator decision), never from a default, so no audit row is deleted early by accident.
 */

export const AUDIT_TTL_COLLECTIONS = Object.freeze(['auditlogs', 'adminactions']);
export const AUDIT_TTL_KEY = Object.freeze({ createdAt: -1 });
const DAY = 24 * 60 * 60;

function configuredDays(env) {
  const n = Number.parseInt(env.AUDIT_RETENTION_DAYS || '', 10);
  return Number.isNaN(n) ? null : n;
}

/** Retention in days for `env` (its `TENANCY_MODE` and `AUDIT_RETENTION_DAYS`). */
export function auditRetentionDays(env = process.env) {
  const configured = configuredDays(env);
  if (String(env.TENANCY_MODE || '').trim().toLowerCase() === 'multi') return Math.max(configured ?? 1825, 1825);
  return configured ?? 365;
}

/** The TTL in seconds the audit indexes should carry for `env`. */
export function auditTtlSeconds(env = process.env) {
  return auditRetentionDays(env) * DAY;
}

/**
 * Brings the live `createdAt` TTL index of each audit collection to `auditTtlSeconds(env)`.
 * A missing collection is skipped (nothing to keep); a collection without the TTL index gets it.
 *
 * @param {import('mongodb').Db} db
 * @param {{ env?: Record<string, string|undefined>, logger?: { info?: Function, warn?: Function } }} [opts]
 * @returns {Promise<{ target: number, collections: Record<string, { from: number|null, to: number|null, action: string }> }>}
 */
export async function alignAuditTtlIndexes(db, { env = process.env, logger = console } = {}) {
  const target = auditTtlSeconds(env);
  const explicit = configuredDays(env) !== null;
  const collections = {};
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const name of AUDIT_TTL_COLLECTIONS) {
    if (!existing.has(name)) { collections[name] = { from: null, to: null, action: 'no-collection' }; continue; }
    const coll = db.collection(name);
    const indexes = await coll.listIndexes().toArray();
    const ttl = indexes.find((i) => JSON.stringify(i.key) === JSON.stringify(AUDIT_TTL_KEY) && typeof i.expireAfterSeconds === 'number');
    if (!ttl) {
      const plain = indexes.find((i) => JSON.stringify(i.key) === JSON.stringify(AUDIT_TTL_KEY));
      if (plain) {
        // A non-TTL index on the same key: collMod cannot add a TTL; leave it and report.
        collections[name] = { from: null, to: null, action: 'non-ttl-index-present' };
        logger.warn?.(`[audit] ${name}: index ${plain.name} on createdAt has no TTL; audit retention is not enforced there`);
        continue;
      }
      await coll.createIndex(AUDIT_TTL_KEY, { expireAfterSeconds: target, background: true });
      collections[name] = { from: null, to: target, action: 'created' };
      continue;
    }
    const from = ttl.expireAfterSeconds;
    if (from === target) { collections[name] = { from, to: from, action: 'unchanged' }; continue; }
    if (target < from && !explicit) {
      collections[name] = { from, to: from, action: 'kept-longer' };
      logger.warn?.(`[audit] ${name}: TTL ${from / DAY} days kept (the default ${target / DAY} days is shorter; set AUDIT_RETENTION_DAYS to shorten)`);
      continue;
    }
    await db.command({ collMod: name, index: { keyPattern: AUDIT_TTL_KEY, expireAfterSeconds: target } });
    collections[name] = { from, to: target, action: target > from ? 'lengthened' : 'shortened' };
    logger.info?.(`[audit] ${name}: TTL ${from / DAY} → ${target / DAY} days`);
  }
  return { target, collections };
}
