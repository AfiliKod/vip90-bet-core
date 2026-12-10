// The platform bootstrap CLI must load server/.env before any model is compiled. Models read TENANCY_MODE at
// module load (User keeps its global identity uniques only in single mode); with the env loaded after hoisted
// static imports, a multi-mode install compiled User as single mode and Mongoose autoIndex rebuilt the global
// uniques that migration 0010 had dropped (found on the soak staging: wallet login E11000 at the second tenant).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, symlinkSync, copyFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('platform-bootstrap.mjs compiles models with the TENANCY_MODE from server/.env', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bootstrap-env-'));
  try {
    // Copies, not symlinks: Node resolves a symlinked module to its real path, so it would read the real tree's .env.
    mkdirSync(join(tmp, 'scripts/lib'), { recursive: true });
    copyFileSync(join(ROOT, 'scripts/platform-bootstrap.mjs'), join(tmp, 'scripts/platform-bootstrap.mjs'));
    for (const f of readdirSync(join(ROOT, 'scripts/lib'))) copyFileSync(join(ROOT, 'scripts/lib', f), join(tmp, 'scripts/lib', f));
    mkdirSync(join(tmp, 'server'));
    for (const f of ['src', 'node_modules', 'package.json']) symlinkSync(join(ROOT, 'server', f), join(tmp, 'server', f));
    writeFileSync(join(tmp, 'server/.env'), 'TENANCY_MODE=multi\nTENANCY_ENFORCEMENT=enforce\n');
    const probe = `
      await import(${JSON.stringify(join(tmp, 'scripts/platform-bootstrap.mjs'))});
      const { default: User } = await import(${JSON.stringify(join(ROOT, 'server/src/models/User.js'))});
      const global = User.schema.indexes().filter(([k, o]) => o.unique && Object.keys(k).length === 1).map(([k]) => Object.keys(k)[0]);
      const paths = ['username', 'email'].filter((p) => User.schema.path(p).options.unique);
      process.stdout.write(JSON.stringify({ mode: process.env.TENANCY_MODE, global, paths }));
    `;
    const env = { ...process.env };
    delete env.TENANCY_MODE; delete env.TENANCY_ENFORCEMENT;
    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', probe], { env, cwd: tmp, encoding: 'utf8' }));
    assert.equal(out.mode, 'multi', 'server/.env was loaded');
    assert.deepEqual(out.paths, [], 'username/email are not globally unique in multi mode');
    assert.deepEqual(out.global, [], 'no global walletAddress/phone unique in multi mode');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('migration tenancy-009 drops User global uniques rebuilt after 0010, keeps the tenant compounds, and is idempotent', async () => {
  const { default: mongoose } = await import('mongoose');
  const saved = process.env.TENANCY_MODE;
  process.env.TENANCY_MODE = 'multi';
  const { default: User } = await import('../src/models/User.js');
  const { default: reapply } = await import('../migrations/0015_tenancy_user_unique_reapply.js');
  await mongoose.connect(process.env.TENANCY_TEST_MONGO_REAPPLY || 'mongodb://127.0.0.1:27017/vip90_test_user_unique_reapply');
  try {
    await mongoose.connection.dropDatabase();
    await User.createCollection();
    // What a single-mode compile + autoIndex rebuilds next to 0010's compounds.
    await User.collection.createIndex({ username: 1 }, { unique: true });
    await User.collection.createIndex({ walletAddress: 1 }, { unique: true, sparse: true });
    await reapply.up();
    await reapply.up();
    const indexes = await User.collection.listIndexes().toArray();
    assert.equal(indexes.some((i) => ['username_1', 'walletAddress_1'].includes(i.name)), false);
    assert.ok(indexes.some((i) => i.name === 'tenant_username_uniq' && i.unique));
    assert.ok(indexes.some((i) => i.name === 'tenant_walletAddress_uniq' && i.unique));
    process.env.TENANCY_MODE = 'single';
    assert.deepEqual(await reapply.up(), { deferred: true });
  } finally {
    process.env.TENANCY_MODE = saved;
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
