/**
 * What every migration is designed to do on an upgrade (rows U1, U2, U3, U7).
 *
 * CORE migrations are listed by name with their designed outcome per tenancy mode. A CORE
 * migration missing from this table fails the suite: a new migration must be classified here
 * when it is added. Product module migrations (`<moduleKey>:<file>`, manifest `migrationsDir`)
 * are not known to CORE: in every pass each of them must be applied or deferred exactly once,
 * never both and never left out; the module's own suite asserts their exact outcome.
 */

/** `apply`: recorded by the pass; `defer`: returns `{ deferred: true }` and stays pending. */
export const CORE_MIGRATION_DESIGN = Object.freeze({
  '0001_baseline': { single: 'apply', multi: 'apply' },
  '0003_rotate_seed_passwords': { single: 'apply', multi: 'apply' },
  'tenancy-001-default-tenant': { single: 'apply', multi: 'apply' },
  'tenancy-002-backfill-tenant-id': { single: 'apply', multi: 'apply' },
  'tenancy-003-compound-indexes': { single: 'apply', multi: 'apply' },
  'tenancy-004-staff-accounts': { single: 'apply', multi: 'apply' },
  'tenancy-005-settings': { single: 'apply', multi: 'apply' },
  'platform-001-bootstrap': { single: 'defer', multi: 'apply' },
  'tenancy-006-user-unique-per-tenant': { single: 'defer', multi: 'apply' },
  'compliance-001-policies': { single: 'defer', multi: 'apply' },
  'finance-001-module-currency-map': { single: 'defer', multi: 'apply' },
  'tenancy-007-compound-indexes-refresh': { single: 'apply', multi: 'apply' },
  'tenancy-008-seed-unique-per-tenant': { single: 'defer', multi: 'apply' },
  'tenancy-009-user-unique-reapply': { single: 'defer', multi: 'apply' },
  'tenancy-010-compound-indexes-tournaments': { single: 'apply', multi: 'apply' },
  'tenancy-011-compound-indexes-module-rounds': { single: 'apply', multi: 'apply' },
  'tenancy-012-compound-indexes-reward-forfeits': { single: 'apply', multi: 'apply' },
  'finance-002-module-currency-map-all-modes': { single: 'apply', multi: 'apply' },
  'tenancy-013-domain-host-normalise': { single: 'apply', multi: 'apply' },
  'tenancy-014-settings-key-not-unique': { single: 'defer', multi: 'apply' },
  'tenancy-015-audit-ttl-retention': { single: 'defer', multi: 'apply' },
});

const names = (list = []) => list.map((m) => (typeof m === 'string' ? m : m.name));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (name, ok, detail) => ({ name, ok: Boolean(ok), detail });

/**
 * Every discovered CORE migration has a designed outcome.
 * @param {{ name: string, module: string|null }[]} discovered
 */
export function checkDesignCoversCore(discovered) {
  const core = discovered.filter((m) => !m.module).map((m) => m.name);
  const missing = core.filter((n) => !CORE_MIGRATION_DESIGN[n]);
  const stale = Object.keys(CORE_MIGRATION_DESIGN).filter((n) => !core.includes(n));
  return [check(
    'design:every-core-migration-classified',
    missing.length === 0 && stale.length === 0,
    missing.length || stale.length
      ? `unclassified: [${missing.join(', ')}]; classified but not discovered: [${stale.join(', ')}]`
      : `${core.length} CORE migrations classified`,
  )];
}

/**
 * One runner pass against the design.
 * @param {{ applied: object[], deferred: object[], skipped: number }} pass the runner's applyAll result
 * @param {{ mode: 'single'|'multi', discovered: { name: string, module: string|null }[], recordedBefore: string[], label: string }} ctx
 */
export function checkPass(pass, { mode, discovered, recordedBefore, label }) {
  const out = [];
  if (!pass) return [check(`${label}:pass-ran`, false, 'pass did not run')];
  const before = new Set(recordedBefore);
  const core = discovered.filter((m) => !m.module && !before.has(m.name));
  const modules = discovered.filter((m) => m.module && !before.has(m.name)).map((m) => m.name);
  const expectApplied = core.filter((m) => CORE_MIGRATION_DESIGN[m.name]?.[mode] === 'apply').map((m) => m.name);
  const expectDeferred = core.filter((m) => CORE_MIGRATION_DESIGN[m.name]?.[mode] === 'defer').map((m) => m.name);
  const isModule = (n) => modules.includes(n);
  const coreApplied = names(pass.applied).filter((n) => !isModule(n));
  const coreDeferred = names(pass.deferred).filter((n) => !isModule(n));
  out.push(check(`${label}:core-applied-as-designed`, same(coreApplied, expectApplied),
    `applied [${coreApplied.join(', ')}], designed [${expectApplied.join(', ')}]`));
  out.push(check(`${label}:core-deferred-as-designed`, same(coreDeferred, expectDeferred),
    `deferred [${coreDeferred.join(', ')}], designed [${expectDeferred.join(', ')}]`));
  const seen = [...names(pass.applied).filter(isModule), ...names(pass.deferred).filter(isModule)].sort();
  out.push(check(`${label}:module-migrations-applied-or-deferred-once`, same(seen, [...modules].sort()),
    modules.length ? `${names(pass.applied).filter(isModule).length} applied, ${names(pass.deferred).filter(isModule).length} deferred of ${modules.length}` : 'no module migration pending'));
  out.push(check(`${label}:skipped-equals-recorded-before`, pass.skipped === discovered.filter((m) => before.has(m.name)).length,
    `skipped ${pass.skipped}, recorded before ${discovered.filter((m) => before.has(m.name)).length}`));
  return out;
}

/**
 * U7: the list-mode report taken before a pass predicts that pass exactly (when no migration
 * of the pass establishes a later migration's precondition, which holds for CORE's mode-based
 * deferrals), and the report taken after it matches the database.
 * @param {object} listed runner `report()` before the pass
 * @param {{ applied: object[], deferred: object[] }} pass
 * @param {object} after runner `report()` after the pass
 * @param {{ recorded: string[], label: string }} ctx `recorded`: names in the migrations collection after the pass
 */
export function checkReport(listed, pass, after, { recorded, label }) {
  const out = [];
  if (!listed || !pass || !after) return [check(`${label}:pass-ran`, false, 'the pass or its list did not run')];
  const moduleNames = new Set([...listed.pending, ...listed.deferred].filter((m) => m.module).map((m) => m.name));
  const core = (list) => names(list).filter((n) => !moduleNames.has(n));
  const mod = (list) => names(list).filter((n) => moduleNames.has(n));
  // CORE: exact. A module migration listed as deferred may still apply in the same pass when an
  // earlier migration of that pass establishes its precondition (a default tenant created by
  // CORE's tenancy-001): the list reports the database as it is now. Pending ones must apply and
  // every deferral must have been listed.
  out.push(check(`${label}:listed-pending-is-applied`, same(core(listed.pending), core(pass.applied))
    && mod(listed.pending).every((n) => names(pass.applied).includes(n)),
    `listed pending [${names(listed.pending).join(', ')}], applied [${names(pass.applied).join(', ')}]`));
  const resolvedInPass = mod(listed.deferred).filter((n) => names(pass.applied).includes(n));
  out.push(check(`${label}:listed-deferred-is-deferred`, same(core(listed.deferred), core(pass.deferred))
    && mod(pass.deferred).every((n) => names(listed.deferred).includes(n)),
    `listed deferred [${names(listed.deferred).join(', ')}], deferred [${names(pass.deferred).join(', ')}]`
    + (resolvedInPass.length ? `; precondition established earlier in the pass: [${resolvedInPass.join(', ')}]` : '')));
  out.push(check(`${label}:deferred-carry-a-reason`, listed.deferred.every((m) => typeof m.reason === 'string' && m.reason),
    listed.deferred.map((m) => `${m.name}: ${m.reason}`).join('; ') || 'none deferred'));
  out.push(check(`${label}:after-applied-matches-db`, same([...names(after.applied)].sort(), [...recorded].sort()),
    `${after.applied.length} listed applied, ${recorded.length} recorded`));
  out.push(check(`${label}:after-nothing-pending`, after.pending.length === 0,
    `pending after the pass: [${names(after.pending).join(', ')}]`));
  out.push(check(`${label}:after-deferred-still-deferred`, same(names(after.deferred), names(pass.deferred)),
    `after [${names(after.deferred).join(', ')}]`));
  out.push(check(`${label}:no-unknown-records`, after.unknown.length === 0, `unknown [${after.unknown.join(', ')}]`));
  return out;
}

export default { CORE_MIGRATION_DESIGN, checkDesignCoversCore, checkPass, checkReport };
