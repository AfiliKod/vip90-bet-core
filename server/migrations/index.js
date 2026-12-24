/**
 * K4 — Migration keşfi + canlı bağlantı.
 *
 * discoverMigrations(): server/migrations/ altındaki migration modüllerini
 * okur, sözleşmeye uymayanları HATA olarak raporlar (sessizce atlamak,
 * "uygulandı sanılan ama koşmayan" migration demektir).
 *
 * Product modules: an installed server module whose manifest declares
 * `migrationsDir` (absolute path, validated by the extension registry) ships its
 * own migrations. They are discovered after CORE's, ordered by module key and
 * then file name, and named `<moduleKey>:<file>` so they can never collide with
 * a CORE migration name. Without such modules the result is exactly CORE's list.
 *
 * createLiveApplyMigration(): D9'un registerUpdateHandler'ına enjekte
 * edilecek gerçek applyMigration — keşif + Migration modeli kaydı birleşimi.
 */
import { readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { createApplyMigration } from './runner.js';
import { assertMigrationsDir } from '../src/extensions/registry.js';

const DEFAULT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MODULE_KEY = /^[a-z0-9][a-z0-9-]*$/;

function isMigrationFile(file) {
  return file.endsWith('.js') && !file.startsWith('_') && file !== 'index.js' && file !== 'runner.js';
}

/** Byte-order sort, the same order `Array.prototype.sort()` gives file names. */
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A file that does not meet the `{ version, up }` contract is an ERROR, never skipped.
 * Optional `deferredReason()`: a read-only probe returning why `up()` would defer now
 * (`{ deferred: true }`), or null; the runner's list mode (`report()`) uses it.
 * Optional `establishedBy`: names of migrations (CORE or module) whose run establishes the
 * precondition `deferredReason()` checks; list mode then reports the migration as pending after
 * such a migration when that one is pending earlier in the same run.
 */
async function loadDefinition(dir, file, label) {
  const mod = await import(pathToFileURL(path.join(dir, file)).href);
  const def = mod.default;
  if (!def || typeof def.version !== 'string' || typeof def.up !== 'function') {
    throw new Error(`Geçersiz migration dosyası: ${label} — { version, up } sözleşmesine uymuyor`);
  }
  if (def.establishedBy !== undefined
    && !(Array.isArray(def.establishedBy) && def.establishedBy.every(n => typeof n === 'string' && n))) {
    throw new Error(`Geçersiz migration dosyası: ${label} — establishedBy must be an array of migration names`);
  }
  return def;
}

const establishedByOf = (def) => (def.establishedBy ? Object.freeze([...def.establishedBy]) : null);

async function migrationFiles(dir) {
  return (await readdir(dir)).filter(isMigrationFile).sort(byCodeUnit);
}

/**
 * `{ key, migrationsDir }` of every installed product module that ships
 * migrations. Runs the same one-time discovery as app boot
 * (`discoverExtensions()`), so the migration CLI, which does not load the app,
 * sees the same modules. Imported lazily: callers that pass their own directory
 * or module list never load the extension registry or its manifests.
 * @returns {Promise<{ key: string, migrationsDir: string }[]>}
 */
export async function installedModuleMigrationSources() {
  const { extensions, discoverExtensions } = await import('../src/extensions/index.js');
  await discoverExtensions();
  return extensions.migrationDirs();
}

/**
 * @param {string} [dir] CORE migration directory
 * @param {{ modules?: { key: string, migrationsDir: string }[] }} [options]
 *   `modules`: the product module sources to include. When omitted, the
 *   installed modules are discovered, but only for the real CORE directory: a
 *   caller that passes its own `dir` gets that directory alone.
 * @returns {Promise<{ version: string, name: string, description: string, up: Function, deferredReason: Function|null, establishedBy: string[]|null, module: string|null, sourceRank: number }[]>}
 *   `module` is the module key (`null` for CORE); `sourceRank` is 0 for CORE and
 *   1.. for modules in key order (the runner orders by it first).
 */
export async function discoverMigrations(dir = DEFAULT_DIR, { modules } = {}) {
  const out = [];
  for (const file of await migrationFiles(dir)) {
    const def = await loadDefinition(dir, file, file);
    out.push({
      version: def.version,
      name: def.name || file.replace(/\.js$/, ''),
      description: def.description || '',
      up: def.up,
      deferredReason: typeof def.deferredReason === 'function' ? def.deferredReason : null,
      establishedBy: establishedByOf(def),
      module: null,
      sourceRank: 0,
    });
  }

  const sources = modules ?? (dir === DEFAULT_DIR ? await installedModuleMigrationSources() : []);
  const seen = new Set();
  for (const source of sources) {
    if (!MODULE_KEY.test(source?.key ?? '')) throw new TypeError(`Invalid module key for migrations: ${source?.key}`);
    if (seen.has(source.key)) throw new Error(`Duplicate module migrations source: ${source.key}`);
    seen.add(source.key);
    assertMigrationsDir(source.migrationsDir, source.key);
  }

  const ordered = [...sources].sort((a, b) => byCodeUnit(a.key, b.key));
  for (const [index, { key, migrationsDir }] of ordered.entries()) {
    for (const file of await migrationFiles(migrationsDir)) {
      const name = `${key}:${file.replace(/\.js$/, '')}`;
      const def = await loadDefinition(migrationsDir, file, name);
      out.push({
        version: def.version,
        name,
        description: def.description || '',
        up: def.up,
        deferredReason: typeof def.deferredReason === 'function' ? def.deferredReason : null,
        establishedBy: establishedByOf(def),
        module: key,
        sourceRank: index + 1,
      });
    }
  }
  return out;
}

/** Gerçek DB kaydıyla (Migration modeli) çalışan applyMigration üretir. */
export function createLiveApplyMigration() {
  return createApplyMigration({
    loadMigrations: () => discoverMigrations(),
    getApplied: async () => {
      const Migration = (await import('../src/models/Migration.js')).default;
      const rows = await Migration.find().select('name').lean();
      return rows.map(r => r.name);
    },
    markApplied: async ({ name, version }) => {
      const Migration = (await import('../src/models/Migration.js')).default;
      await Migration.updateOne({ name }, { $setOnInsert: { name, version } }, { upsert: true });
    },
  });
}
