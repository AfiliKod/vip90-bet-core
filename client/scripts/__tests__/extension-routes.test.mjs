import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appRoutePatterns, extensionRoutePatterns, writeManifest } from '../emit-route-manifest.mjs';
import { appNavigateAllowlist } from '../pwa-route-allowlist.mjs';

test('installed module metadata reaches both HTTP routes and PWA; removing it restores CORE-only routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'extension-routes-'));
  try {
    const app = join(dir, 'App.jsx');
    writeFileSync(app, '<Routes><Route path="/" /><Route path="/login" /></Routes>');
    assert.deepEqual(appRoutePatterns(app), ['/', '/login']);
    const moduleDir = join(dir, 'premium/fixture');
    mkdirSync(moduleDir, { recursive: true });
    const metadata = join(moduleDir, 'routes.json');
    writeFileSync(metadata, JSON.stringify(['/fixture', '/fixture/play/:game', '/login']));
    assert.deepEqual(appRoutePatterns(app), ['/', '/login']); // metadata alone is not an installation
    writeFileSync(join(moduleDir, 'module.jsx'), 'export default { key: "fixture" };');
    assert.deepEqual(appRoutePatterns(app), ['/', '/login', '/fixture', '/fixture/play/:game']);
    assert.deepEqual(writeManifest({ appPath: app, outPath: join(dir, 'routes.json') }).patterns, appRoutePatterns(app));
    const [allow] = appNavigateAllowlist(app);
    assert.equal(allow.test('/fixture/play/dice?test=1'), true);
    assert.equal(allow.test('/fixture/unknown'), false);
    assert.equal(allow.test('/fixtures'), false);
    rmSync(moduleDir, { recursive: true });
    assert.deepEqual(appRoutePatterns(app), ['/', '/login']);
    assert.equal(appNavigateAllowlist(app)[0].test('/fixture'), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('module metadata rejects root overrides, wildcards, optional segments and malformed paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'extension-routes-'));
  try {
    const mod = join(dir, 'fixture');
    mkdirSync(mod);
    writeFileSync(join(mod, 'module.js'), 'export default { key: "fixture" };');
    for (const value of [{}, [null], ['/'], ['/*'], ['/fixture/*'], ['/fixture/:id?'], ['/api?x=1'], ['relative'], ['/fixture//page']]) {
      writeFileSync(join(mod, 'routes.json'), JSON.stringify(value));
      assert.throws(() => extensionRoutePatterns(dir), /Invalid extension route metadata/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
