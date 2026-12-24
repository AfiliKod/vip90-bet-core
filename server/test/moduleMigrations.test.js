/**
 * Product modules can ship migrations (`migrationsDir` in the server manifest).
 * Fake module directories live in a temp folder; no database is used.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExtensionRegistry, assertMigrationsDir } from '../src/extensions/registry.js';
import { discoverMigrations } from '../migrations/index.js';
import { createMigrationRunner } from '../migrations/runner.js';

const coreDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'migrations-sample');
const CORE_NAMES = ['0001_first', '0002_second'];

let tmp;
let alphaDir;
let betaDir;
let emptyDir;
let badDir;
let linkedDir;
let badLinkDir;
let filePath;

const migrationSource = (version, extra = '') => `export default { version: '${version}', ${extra} async up() {} };\n`;

before(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'module-migrations-'));
  alphaDir = path.join(tmp, 'alpha', 'migrations');
  betaDir = path.join(tmp, 'beta', 'migrations');
  emptyDir = path.join(tmp, 'empty');
  badDir = path.join(tmp, 'bad');
  await Promise.all([alphaDir, betaDir, emptyDir, badDir].map(d => mkdir(d, { recursive: true })));
  // Same file name as a CORE migration: the namespace keeps the records apart.
  await writeFile(path.join(betaDir, '0001_first.js'), migrationSource('0.0.1'));
  await writeFile(path.join(betaDir, '0002_later.js'), migrationSource('0.0.2', "name: 'ignored-own-name', description: 'beta two',"));
  await writeFile(path.join(betaDir, '_draft.js'), 'throw new Error("drafts are never imported");\n');
  await writeFile(path.join(betaDir, 'notes.txt'), 'not a migration\n');
  await writeFile(path.join(alphaDir, '0001_alpha.js'), migrationSource('9.9.9'));
  await writeFile(path.join(badDir, '0001_bad.js'), 'export default { up() {} };\n');
  linkedDir = path.join(tmp, 'linked');
  badLinkDir = path.join(tmp, 'badlink');
  await Promise.all([linkedDir, badLinkDir].map(d => mkdir(d, { recursive: true })));
  await writeFile(path.join(linkedDir, '0001_linked.js'), migrationSource('0.0.1', "establishedBy: ['0001_first'],"));
  await writeFile(path.join(badLinkDir, '0001_badlink.js'), migrationSource('0.0.1', "establishedBy: '0001_first',"));
  filePath = path.join(tmp, 'file.js');
  await writeFile(filePath, '');
});

after(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('manifest migrationsDir validation', () => {
  test('the registry accepts an absolute existing directory and lists it', () => {
    const r = createExtensionRegistry();
    r.register({ key: 'beta', migrationsDir: betaDir });
    r.register({ key: 'plain' });
    assert.deepEqual(r.migrationDirs(), [{ key: 'beta', migrationsDir: betaDir }]);
  });

  test('a module without migrations leaves the list empty', () => {
    const r = createExtensionRegistry();
    r.register({ key: 'plain' });
    assert.deepEqual(r.migrationDirs(), []);
  });

  for (const [label, value, pattern] of [
    ['a non-string', 42, /directory path string/],
    ['an empty string', '', /directory path string/],
    ['a relative path', 'migrations', /absolute path/],
    ['a missing directory', path.join('/', 'definitely', 'missing', 'dir'), /no such directory/],
    ['a file', null, /not a directory/],
  ]) {
    test(`the registry refuses ${label}`, () => {
      const r = createExtensionRegistry();
      const dir = value === null ? filePath : value;
      assert.throws(() => r.register({ key: 'beta', migrationsDir: dir }), pattern);
      assert.deepEqual(r.keys(), [], 'a refused manifest is not registered');
      assert.throws(() => assertMigrationsDir(dir, 'beta'), pattern);
    });
  }
});

describe('discoverMigrations with product modules', () => {
  test('without modules the result is exactly CORE', async () => {
    const found = await discoverMigrations(coreDir, { modules: [] });
    assert.deepEqual(found.map(m => m.name), CORE_NAMES);
    assert.ok(found.every(m => m.module === null && m.sourceRank === 0));
    // A caller passing its own directory does not get installed modules.
    assert.deepEqual((await discoverMigrations(coreDir)).map(m => m.name), CORE_NAMES);
  });

  test('CORE first, then modules by key, then file name; names are <moduleKey>:<file>', async () => {
    const found = await discoverMigrations(coreDir, {
      modules: [{ key: 'beta', migrationsDir: betaDir }, { key: 'alpha', migrationsDir: alphaDir }, { key: 'empty', migrationsDir: emptyDir }],
    });
    assert.deepEqual(found.map(m => m.name), [...CORE_NAMES, 'alpha:0001_alpha', 'beta:0001_first', 'beta:0002_later']);
    assert.deepEqual(found.map(m => m.sourceRank), [0, 0, 1, 2, 2]);
    assert.deepEqual(found.map(m => m.module), [null, null, 'alpha', 'beta', 'beta']);
    const later = found.find(m => m.name === 'beta:0002_later');
    assert.equal(later.version, '0.0.2');
    assert.equal(later.description, 'beta two');
  });

  test('module sources are validated like manifests', async () => {
    await assert.rejects(() => discoverMigrations(coreDir, { modules: [{ key: 'beta', migrationsDir: 'relative' }] }), /absolute path/);
    await assert.rejects(() => discoverMigrations(coreDir, { modules: [{ key: 'Bad Key', migrationsDir: betaDir }] }), /Invalid module key/);
    await assert.rejects(() => discoverMigrations(coreDir, {
      modules: [{ key: 'beta', migrationsDir: betaDir }, { key: 'beta', migrationsDir: alphaDir }],
    }), /Duplicate module migrations source/);
  });

  test('establishedBy is carried through, null when absent, and must be an array of names', async () => {
    const found = await discoverMigrations(coreDir, { modules: [{ key: 'linked', migrationsDir: linkedDir }] });
    assert.deepEqual(found.find(m => m.name === 'linked:0001_linked').establishedBy, ['0001_first']);
    assert.ok(found.filter(m => m.module === null).every(m => m.establishedBy === null));
    await assert.rejects(() => discoverMigrations(coreDir, { modules: [{ key: 'badlink', migrationsDir: badLinkDir }] }),
      /badlink:0001_badlink .*establishedBy/);
  });

  test('a module file that breaks the contract is an error naming the module', async () => {
    await assert.rejects(() => discoverMigrations(coreDir, { modules: [{ key: 'bad', migrationsDir: badDir }] }), /bad:0001_bad/);
  });
});

describe('runner with module migrations', () => {
  const load = () => discoverMigrations(coreDir, {
    modules: [{ key: 'beta', migrationsDir: betaDir }, { key: 'alpha', migrationsDir: alphaDir }],
  });

  test('applies CORE first regardless of module versions, records namespaced names, is idempotent', async () => {
    const applied = [];
    const runner = createMigrationRunner({
      migrations: await load(),
      getApplied: async () => [...applied],
      markApplied: async ({ name }) => { applied.push(name); },
    });
    const first = await runner.applyAll();
    assert.deepEqual(first.applied.map(m => m.name), [...CORE_NAMES, 'alpha:0001_alpha', 'beta:0001_first', 'beta:0002_later']);
    assert.ok(applied.includes('0001_first') && applied.includes('beta:0001_first'), 'CORE and module records stay apart');
    const second = await runner.applyAll();
    assert.deepEqual(second.applied, []);
    assert.equal(second.skipped, 5);
  });

  test('targetVersion bounds CORE migrations only', async () => {
    const runner = createMigrationRunner({
      migrations: await load(),
      getApplied: async () => [],
      markApplied: async () => {},
    });
    const r = await runner.applyAll({ targetVersion: '0.1.0' });
    // CORE fixtures are 0.2.0 (above the target); module versions are their own line.
    assert.deepEqual(r.applied.map(m => m.name), ['alpha:0001_alpha', 'beta:0001_first', 'beta:0002_later']);
  });

  test('a deferred module migration is not recorded and runs on a later pass', async () => {
    let ready = false;
    const applied = [];
    const migrations = [
      { version: '0.1.0', name: '0001_core', up: async () => {}, sourceRank: 0, module: null },
      { version: '0.0.1', name: 'beta:0001_wait', up: async () => (ready ? undefined : { deferred: true }), sourceRank: 1, module: 'beta' },
    ];
    const runner = createMigrationRunner({ migrations, getApplied: async () => [...applied], markApplied: async ({ name }) => { applied.push(name); } });
    const first = await runner.applyAll();
    assert.deepEqual(first.applied.map(m => m.name), ['0001_core']);
    assert.deepEqual(first.deferred.map(m => m.name), ['beta:0001_wait']);
    ready = true;
    const second = await runner.applyAll();
    assert.deepEqual(second.applied.map(m => m.name), ['beta:0001_wait']);
    assert.deepEqual(applied, ['0001_core', 'beta:0001_wait']);
  });
});
