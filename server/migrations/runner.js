/**
 * K4 — Migration koşucusu çekirdeği.
 *
 * D9'un `registerUpdateHandler`'ı gerçek dosya/migration uygulamasını
 * `applyMigration({ version, manifest })` imzasıyla enjekte edilebilir
 * bekliyor — bu modülün `createApplyMigration`'ı tam o sözleşmeyi sağlar.
 *
 * Güvenceler (kabul kriteri: sıralı, idempotent, veri kaybısız):
 * - Sıralama semver sayısal (0.10.0 > 0.9.0), dosya adına güvenilmez.
 * - Her migration başarıdan SONRA işaretlenir; patlayan işaretlenmez,
 *   bir sonraki koşu kaldığı yerden devam eder.
 * - Zaten işaretli olanlar atlanır (idempotent).
 */

export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** CORE migrations have rank 0; product module migrations 1.. (migrations/index.js). */
const rankOf = (m) => m.sourceRank ?? 0;

/**
 * CORE first (semver, then name, as before), then each product module in key
 * order, its migrations by file name. A module's `version` is its own release
 * line, so it neither reorders it against CORE nor is compared with CORE's
 * `targetVersion`.
 */
function compareMigrations(a, b) {
  const rank = rankOf(a) - rankOf(b);
  if (rank) return rank;
  if (rankOf(a) === 0) return compareVersions(a.version, b.version) || String(a.name).localeCompare(String(b.name));
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * @param {Array<{version:string,name:string,up:Function}>} migrations
 * @param {() => Promise<string[]>} getApplied — işaretli migration adları
 * @param {(m:{name:string,version:string}) => Promise<void>} markApplied
 */
export function createMigrationRunner({ migrations, getApplied, markApplied }) {
  const sorted = [...migrations].sort(compareMigrations);
  // targetVersion is a CORE release: it bounds CORE migrations only.
  const withinTarget = (m, targetVersion) =>
    !targetVersion || rankOf(m) !== 0 || compareVersions(m.version, targetVersion) <= 0;

  async function pending() {
    const applied = new Set(await getApplied());
    return sorted.filter(m => !applied.has(m.name));
  }

  /**
   * @param {{targetVersion?:string, onApply?:(m)=>void}} opts
   * targetVersion verilirse yalnızca o sürüme DAHİL (≤) CORE migration'ları koşar;
   * ürün modülü migration'ları bu sınırdan etkilenmez.
   */
  async function applyAll({ targetVersion, onApply } = {}) {
    const appliedSet = new Set(await getApplied());
    const awaiting = sorted.filter(m => !appliedSet.has(m.name));
    const applicable = awaiting.filter(m => withinTarget(m, targetVersion));
    // Zaten uygulanmış olduğu için atlananlar (hedefin üzerindekiler dahil değil)
    const skipped = sorted.filter(m => appliedSet.has(m.name) && withinTarget(m, targetVersion)).length;

    const applied = [];
    const deferred = [];
    for (const m of applicable) {
      const result = await m.up(); // patlarsa aşağıdaki markApplied çalışmaz → retry buradan devam eder
      // A migration that cannot run on this install yet (e.g. multi-mode only) returns
      // { deferred: true }: it is not recorded, so a later run applies it once it can.
      if (result?.deferred) {
        deferred.push({ name: m.name, version: m.version });
        continue;
      }
      await markApplied({ name: m.name, version: m.version });
      applied.push({ name: m.name, version: m.version });
      if (onApply) onApply(m);
    }
    return { applied, skipped, deferred };
  }

  /**
   * List mode (U7): classify every migration without applying anything.
   * - `applied`: recorded in the migrations collection;
   * - `pending`: not recorded, the next run applies it;
   * - `deferred`: not recorded, and its `deferredReason()` probe says it cannot run on this
   *   install now (the next run would return `{ deferred: true }` and leave it pending);
   * - `beyondTarget`: not recorded, above `targetVersion` (CORE migrations only);
   * - `unknown`: recorded names no discovered migration carries (a removed module, a renamed file).
   * The probe is evaluated against the database as it is now: a precondition that an earlier
   * pending migration of the same run would establish (for example a default tenant) is still
   * reported as deferred until that migration has run.
   * @param {{ targetVersion?: string }} [opts]
   */
  async function report({ targetVersion } = {}) {
    const recorded = await getApplied();
    const appliedSet = new Set(recorded);
    const out = { applied: [], pending: [], deferred: [], beyondTarget: [], unknown: [] };
    for (const m of sorted) {
      const entry = { name: m.name, version: m.version, module: m.module ?? null };
      if (appliedSet.has(m.name)) out.applied.push(entry);
      else if (!withinTarget(m, targetVersion)) out.beyondTarget.push(entry);
      else {
        const reason = typeof m.deferredReason === 'function' ? await m.deferredReason() : null;
        if (reason) out.deferred.push({ ...entry, reason: String(reason) });
        else out.pending.push(entry);
      }
    }
    const known = new Set(sorted.map(m => m.name));
    out.unknown = recorded.filter(name => !known.has(name)).sort();
    return out;
  }

  return { pending, applyAll, report };
}

/**
 * registerUpdateHandler sözleşmesi: applyMigration({ version, manifest }).
 * Manifest D9 tarafından doğrulanmış gelir; bu katman DB migration'larını
 * hedef sürüme kadar uygular.
 */
export function createApplyMigration({ loadMigrations, getApplied, markApplied }) {
  return async function applyMigration({ version }) {
    const migrations = await loadMigrations();
    const runner = createMigrationRunner({ migrations, getApplied, markApplied });
    return runner.applyAll({ targetVersion: version });
  };
}
