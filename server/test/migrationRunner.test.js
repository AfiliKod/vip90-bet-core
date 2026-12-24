import { test, describe } from 'node:test';
import assert from 'node:assert';
import { compareVersions, createMigrationRunner } from '../migrations/runner.js';

const mig = (version, name, up = async () => {}) => ({ version, name, up });

describe('compareVersions', () => {
  test('sayısal karşılaştırma yapar (sözcük sırası değil)', () => {
    assert.strictEqual(compareVersions('0.10.0', '0.9.0'), 1);
    assert.strictEqual(compareVersions('0.9.0', '0.10.0'), -1);
    assert.strictEqual(compareVersions('1.0.0', '1.0.0'), 0);
    assert.strictEqual(compareVersions('2.0.0', '1.9.9'), 1);
  });
});

describe('createMigrationRunner', () => {
  const setup = ({ applied = [], migrations } = {}) => {
    const marked = [];
    const runner = createMigrationRunner({
      migrations: migrations ?? [
        mig('0.1.0', '0001_baseline'),
        mig('0.2.0', '0002_add_index'),
        mig('0.10.0', '0003_big_change'),
      ],
      getApplied: async () => [...applied],
      markApplied: async (m) => marked.push(m),
    });
    return { runner, marked };
  };

  test('pending(): uygulanmamışları sürüm sırasına göre döner', async () => {
    const { runner } = setup({ applied: ['0001_baseline'] });
    const p = await runner.pending();
    assert.deepStrictEqual(p.map(m => m.name), ['0002_add_index', '0003_big_change']);
  });

  test('applyAll(): sırayla uygular ve her birini işaretler', async () => {
    const { runner, marked } = setup();
    const order = [];
    const r = await runner.applyAll({
      onApply: (m) => order.push(m.name),
    });
    assert.deepStrictEqual(order, ['0001_baseline', '0002_add_index', '0003_big_change']);
    assert.strictEqual(r.applied.length, 3);
    assert.strictEqual(r.skipped, 0);
    assert.strictEqual(marked.length, 3);
  });

  test('idempotent: ikinci çalıştırma hiçbir şey uygulamaz', async () => {
    let appliedList = [];
    const marked = [];
    const makeRunner = () => createMigrationRunner({
      migrations: [mig('0.1.0', 'm1'), mig('0.2.0', 'm2')],
      getApplied: async () => [...appliedList],
      markApplied: async (m) => { marked.push(m); appliedList.push(m.name); },
    });
    await makeRunner().applyAll();
    const second = await makeRunner().applyAll();
    assert.strictEqual(second.applied.length, 0);
    assert.strictEqual(second.skipped, 2);
    assert.strictEqual(marked.length, 2); // toplamda sadece ilk koşuda işaretlendi
  });

  test('targetVersion: hedefin üzerindeki sürümler uygulanmaz', async () => {
    const { runner } = setup();
    const r = await runner.applyAll({ targetVersion: '0.2.0' });
    assert.deepStrictEqual(r.applied.map(m => m.name), ['0001_baseline', '0002_add_index']);
  });

  test('hata durumunda: öncekiler işaretli kalır, hataya denk gelen işaretlenmez, hata yükselir', async () => {
    const marked = [];
    let appliedList = [];
    const runner = createMigrationRunner({
      migrations: [
        mig('0.1.0', 'm1'),
        mig('0.2.0', 'm2_patlar', async () => { throw new Error('db kilitli'); }),
        mig('0.3.0', 'm3'),
      ],
      getApplied: async () => [...appliedList],
      markApplied: async (m) => { marked.push(m); appliedList.push(m.name); },
    });
    await assert.rejects(() => runner.applyAll(), /db kilitli/);
    assert.deepStrictEqual(marked.map(m => m.name), ['m1']);
    // Düzeltildikten sonra yeniden koşu kaldığı yerden devam eder (m1 atlanır)
    appliedList = [...marked.map(m => m.name)];
    const fixedRunner = createMigrationRunner({
      migrations: [
        mig('0.1.0', 'm1'),
        mig('0.2.0', 'm2_patlar'),
        mig('0.3.0', 'm3'),
      ],
      getApplied: async () => [...appliedList],
      markApplied: async (m) => { marked.push(m); appliedList.push(m.name); },
    });
    const r = await fixedRunner.applyAll();
    assert.deepStrictEqual(r.applied.map(m => m.name), ['m2_patlar', 'm3']);
  });
});

describe('createMigrationRunner report() — list mode (U7)', () => {
  test('classifies applied / pending / deferred / beyond target / unknown without applying anything', async () => {
    let ran = 0;
    const up = async () => { ran += 1; };
    const runner = createMigrationRunner({
      migrations: [
        mig('0.1.0', 'm1', up),
        { ...mig('0.2.0', 'm2_multi', up), deferredReason: async () => 'multi mode only' },
        { ...mig('0.3.0', 'm3_probe_null', up), deferredReason: () => null },
        mig('0.9.0', 'm9_beyond', up),
        { version: '0.1.0', name: 'mod:0001_x', up, module: 'mod', sourceRank: 1 },
      ],
      getApplied: async () => ['m1', 'removed_module:0001_gone'],
      markApplied: async () => { throw new Error('report() must not mark anything'); },
    });
    const r = await runner.report({ targetVersion: '0.5.0' });
    assert.strictEqual(ran, 0, 'no migration ran');
    assert.deepStrictEqual(r.applied.map(m => m.name), ['m1']);
    assert.deepStrictEqual(r.pending.map(m => m.name), ['m3_probe_null', 'mod:0001_x']);
    assert.deepStrictEqual(r.deferred, [{ name: 'm2_multi', version: '0.2.0', module: null, reason: 'multi mode only' }]);
    assert.deepStrictEqual(r.beyondTarget.map(m => m.name), ['m9_beyond']);
    assert.deepStrictEqual(r.unknown, ['removed_module:0001_gone']);
    assert.strictEqual(r.pending[1].module, 'mod');
  });

  test('the report predicts the next applyAll when no earlier migration changes a later probe', async () => {
    const recorded = [];
    let multi = false;
    const runner = createMigrationRunner({
      migrations: [
        mig('0.1.0', 'a'),
        { ...mig('0.2.0', 'b'), deferredReason: () => (multi ? null : 'multi only'), up: async () => (multi ? undefined : { deferred: true }) },
      ],
      getApplied: async () => [...recorded],
      markApplied: async (m) => { recorded.push(m.name); },
    });
    const before = await runner.report();
    const run = await runner.applyAll();
    assert.deepStrictEqual(run.applied.map(m => m.name), before.pending.map(m => m.name));
    assert.deepStrictEqual(run.deferred.map(m => m.name), before.deferred.map(m => m.name));
    const after = await runner.report();
    assert.deepStrictEqual(after.applied.map(m => m.name), ['a']);
    assert.deepStrictEqual(after.deferred.map(m => m.name), ['b']);
    multi = true;
    assert.deepStrictEqual((await runner.report()).pending.map(m => m.name), ['b']);
  });

  test('establishedBy: a deferral an earlier pending migration resolves is listed as pending after it', async () => {
    const recorded = [];
    let roles = false;
    const probe = () => (roles ? null : 'roles do not exist yet');
    const runner = createMigrationRunner({
      migrations: [
        { ...mig('0.1.0', 'seed_roles'), up: async () => { roles = true; } },
        { ...mig('0.2.0', 'mode_only'), deferredReason: () => 'multi only', up: async () => ({ deferred: true }) },
        { version: '0.1.0', name: 'mod:0001_needs_roles', module: 'mod', sourceRank: 1,
          establishedBy: ['mode_only', 'seed_roles'], deferredReason: probe,
          up: async () => (roles ? undefined : { deferred: true }) },
        { version: '0.1.0', name: 'mod:0002_no_link', module: 'mod', sourceRank: 1, deferredReason: probe,
          up: async () => (roles ? undefined : { deferred: true }) },
      ],
      getApplied: async () => [...recorded],
      markApplied: async (m) => { recorded.push(m.name); },
    });
    const before = await runner.report();
    // The deferred `mode_only` is not counted; `seed_roles` is pending earlier in the run.
    assert.deepStrictEqual(before.pending, [
      { name: 'seed_roles', version: '0.1.0', module: null },
      { name: 'mod:0001_needs_roles', version: '0.1.0', module: 'mod', after: 'seed_roles', reason: 'roles do not exist yet' },
    ]);
    // Without establishedBy the probe is read against the database as it is now.
    assert.deepStrictEqual(before.deferred.map(m => m.name), ['mode_only', 'mod:0002_no_link']);
    const run = await runner.applyAll();
    assert.deepStrictEqual(run.applied.map(m => m.name), ['seed_roles', 'mod:0001_needs_roles', 'mod:0002_no_link']);
    const after = await runner.report();
    assert.deepStrictEqual(after.pending, []);
    assert.deepStrictEqual(after.deferred.map(m => m.name), ['mode_only']);
  });

  test('establishedBy: a migration that already ran does not turn a deferral into pending', async () => {
    const runner = createMigrationRunner({
      migrations: [
        mig('0.1.0', 'seed_roles'),
        { ...mig('0.2.0', 'needs_roles'), establishedBy: ['seed_roles'], deferredReason: () => 'roles missing' },
      ],
      getApplied: async () => ['seed_roles'],
      markApplied: async () => {},
    });
    const r = await runner.report();
    assert.deepStrictEqual(r.pending, []);
    assert.deepStrictEqual(r.deferred, [{ name: 'needs_roles', version: '0.2.0', module: null, reason: 'roles missing' }]);
  });
});

describe('createApplyMigration — registerUpdateHandler bağlantısı', () => {
  test('{version} hedefiyle applyAll çağırır ve özet döner', async () => {
    let appliedList = [];
    const applyMigration = createApplyMigrationForTest({
      loadMigrations: async () => [mig('0.1.0', 'm1'), mig('0.2.0', 'm2')],
      getApplied: async () => [...appliedList],
      markApplied: async (m) => { appliedList.push(m.name); },
    });
    const summary = await applyMigration({
      version: '0.2.0',
      manifest: [{ file: 'server/src/x.js', checksum: 'abc' }],
    });
    assert.deepStrictEqual(summary.applied.map(m => m.name), ['m1', 'm2']);
    // Aynı sürüm tekrar gelirse no-op (idempotent)
    const again = await applyMigration({ version: '0.2.0', manifest: [{ file: 'x', checksum: 'y' }] });
    assert.strictEqual(again.applied.length, 0);
  });

  test('gerçek registerUpdateHandler ile uçtan uca çalışır', async () => {
    const { createActionRegistry } = await import('../src/agent/registry.js');
    const { registerUpdateHandler } = await import('../src/agent/updatePackage.js');
    let appliedList = [];
    const applyMigration = createApplyMigrationForTest({
      loadMigrations: async () => [mig('0.1.0', 'm1'), mig('0.5.0', 'm5')],
      getApplied: async () => [...appliedList],
      markApplied: async (m) => { appliedList.push(m.name); },
    });
    const registry = createActionRegistry();
    registerUpdateHandler(registry, { applyMigration, currentVersion: () => '0.4.0' });
    const result = await registry.execute('APPLY_UPDATE', {
      version: '0.5.0',
      manifest: [{ file: 'a.js', checksum: 'x' }, { file: 'b.js', checksum: 'y' }],
    });
    assert.deepStrictEqual(result.applied.map(m => m.name), ['m1', 'm5']);
  });
});

// Gerçek modül henüz yokken bile testi çalıştırabilmek için köprü:
// implementasyon geldiğinde bu yardımcı gerçek createApplyMigration'a
// devretmelidir. Şimdilik yoksa test doğru sebepten kırmızıdır.
import { createApplyMigration as realCreateApplyMigration } from '../migrations/runner.js';
function createApplyMigrationForTest(deps) {
  return realCreateApplyMigration(deps);
}
