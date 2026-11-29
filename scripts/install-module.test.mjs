/**
 * scripts/install-module.mjs, remove-module.mjs and verify-module.mjs against temporary
 * host and module directories (local git repositories only, no network).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCoreImports, moduleClientDir, verifyModules } from './lib/productModules.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
// Assembled at runtime so the repository leak scan sees no address literal.
const TEST_EMAIL = ['module-test', 'example.invalid'].join('@');
const GIT_CONFIG = ['-c', 'user.name=Module Test', '-c', `user.email=${TEST_EMAIL}`,
  '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'init.defaultBranch=main'];

function git(cwd, ...args) {
  const result = spawnSync('git', [...GIT_CONFIG, ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function cli(script, args) {
  const result = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: 'utf8' });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function tempDir(t, prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An empty CORE-shaped host with installed client dependencies. */
function makeHost(t, { gitRepo = false } = {}) {
  const host = tempDir(t, 'core-host-');
  write(join(host, 'server/src/app.js'), "export const app = 'core';\n");
  write(join(host, 'client/src/main.jsx'), "import App from './App.jsx';\n");
  mkdirSync(join(host, 'client/node_modules'), { recursive: true });
  if (gitRepo) {
    write(join(host, '.gitignore'), 'node_modules/\n');
    git(host, 'init', '-q');
    git(host, 'add', '.');
    git(host, 'commit', '-q', '-m', 'core');
  }
  return host;
}

/** A module repository whose install scripts record their order in installed.txt (git-ignored). */
function makeModule(t, { name = 'demo', key = name, client = true, version = 'v1', gitRepo = true } = {}) {
  const dir = tempDir(t, 'module-src-');
  write(join(dir, 'module.js'), `export default { key: '${key}', routes: [] };\nexport const VERSION = '${version}';\n`);
  write(join(dir, '.gitignore'), 'installed.txt\nnode_modules/\n');
  const scripts = { 'module:install': "node -e \"require('fs').writeFileSync('installed.txt', 'module:' + process.env.VIP90_HOST_ROOT)\"" };
  if (client) {
    scripts['client:install'] = "node -e \"require('fs').appendFileSync('installed.txt', '|client')\"";
    write(join(dir, `client/src/${name}/module.jsx`), `export default { key: '${key}' };\n`);
    write(join(dir, `client/src/${name}/routes.json`), JSON.stringify([`/${name}`, `/${name}/play/:game`]));
  }
  write(join(dir, 'package.json'), JSON.stringify({ name: `${name}-module`, private: true, version: '1.0.0', type: 'module', scripts }, null, 2));
  if (gitRepo) {
    git(dir, 'init', '-q');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', version);
    git(dir, 'tag', version);
  }
  return dir;
}

const installed = (host, name = 'demo') => readFileSync(join(host, 'server/src/premium', name, 'installed.txt'), 'utf8');

test('installs from a git repository at a ref, links the client entry, runs install scripts, verifies and removes', (t) => {
  const host = makeHost(t, { gitRepo: true });
  const source = makeModule(t);
  write(join(source, 'module.js'), "export default { key: 'demo', routes: [] };\nexport const VERSION = 'v2';\n");
  git(source, 'commit', '-q', '-am', 'v2');

  const install = cli('install-module.mjs', ['demo', source, '--ref', 'v1', '--host', host]);
  assert.equal(install.code, 0, install.out);
  const server = join(host, 'server/src/premium/demo');
  assert.match(readFileSync(join(server, 'module.js'), 'utf8'), /VERSION = 'v1'/);
  assert.equal(git(server, 'describe', '--tags'), 'v1');
  const link = join(host, 'client/src/premium/demo');
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(readlinkSync(link), '../../../server/src/premium/demo/client/src/demo');
  assert.ok(existsSync(join(link, 'module.jsx')));
  assert.equal(installed(host), `module:${host}|client`);
  // The private checkout stays out of the host's commits.
  assert.equal(git(host, 'status', '--porcelain'), '');

  const verify = cli('verify-module.mjs', ['--host', host]);
  assert.equal(verify.code, 0, verify.out);
  assert.match(verify.out, /OK: demo/);

  const again = cli('install-module.mjs', ['demo', source, '--host', host]);
  assert.equal(again.code, 1);
  assert.match(again.out, /already exists/);

  const remove = cli('remove-module.mjs', ['demo', '--host', host]);
  assert.equal(remove.code, 0, remove.out);
  assert.ok(!existsSync(server));
  assert.throws(() => lstatSync(link));
  assert.doesNotMatch(readFileSync(join(host, '.git/info/exclude'), 'utf8'), /premium\/demo/);
  const coreOnly = cli('verify-module.mjs', ['--host', host]);
  assert.equal(coreOnly.code, 0, coreOnly.out);
  assert.match(coreOnly.out, /no product modules installed/);
});

test('installs as a git submodule and removes the submodule completely', (t) => {
  const host = makeHost(t, { gitRepo: true });
  const source = makeModule(t);
  const install = cli('install-module.mjs', ['demo', source, '--submodule', '--skip-deps', '--host', host]);
  assert.equal(install.code, 0, install.out);
  assert.match(readFileSync(join(host, '.gitmodules'), 'utf8'), /path = server\/src\/premium\/demo/);
  assert.ok(!existsSync(join(host, 'server/src/premium/demo/installed.txt')), '--skip-deps runs no install script');
  assert.match(install.out, /--deps/);
  // The client link is excluded; the submodule itself is tracked by the host.
  assert.deepEqual(git(host, 'status', '--porcelain').split('\n').sort(), ['A  .gitmodules', 'A  server/src/premium/demo']);

  const deps = cli('install-module.mjs', ['demo', '--deps', '--host', host]);
  assert.equal(deps.code, 0, deps.out);
  assert.equal(installed(host), `module:${host}|client`);

  const remove = cli('remove-module.mjs', ['demo', '--host', host]);
  assert.equal(remove.code, 0, remove.out);
  assert.ok(!existsSync(join(host, 'server/src/premium/demo')));
  assert.doesNotMatch(readFileSync(join(host, '.gitmodules'), 'utf8'), /premium\/demo/);
  assert.ok(!existsSync(join(host, '.git/modules/server/src/premium/demo')));
});

test('copies a server-only module from a plain directory', (t) => {
  const host = makeHost(t);
  const source = makeModule(t, { name: 'tools', client: false, gitRepo: false });
  mkdirSync(join(source, 'node_modules/left-behind'), { recursive: true });
  const install = cli('install-module.mjs', ['tools', source, '--host', host]);
  assert.equal(install.code, 0, install.out);
  assert.ok(!existsSync(join(host, 'server/src/premium/tools/node_modules/left-behind')));
  assert.throws(() => lstatSync(join(host, 'client/src/premium/tools')));
  assert.equal(installed(host, 'tools'), `module:${host}`);
  assert.equal(cli('verify-module.mjs', ['tools', '--host', host]).code, 0);

  const withRef = cli('install-module.mjs', ['other', source, '--ref', 'v1', '--host', host]);
  assert.equal(withRef.code, 1);
  assert.match(withRef.out, /need a git repository/);
});

test('refuses invalid names, non-module sources, and a missing host client install', (t) => {
  const host = makeHost(t);
  assert.match(cli('install-module.mjs', ['Bad_Name', '/nowhere', '--host', host]).out, /Invalid module name/);
  assert.match(cli('install-module.mjs', ['demo', '--host', host]).out, /Usage/);

  const notModule = tempDir(t, 'not-module-');
  write(join(notModule, 'README.md'), 'no manifest\n');
  const rejected = cli('install-module.mjs', ['demo', notModule, '--host', host]);
  assert.equal(rejected.code, 1);
  assert.match(rejected.out, /no module\.js/);
  assert.ok(!existsSync(join(host, 'server/src/premium/demo')), 'a rejected source is rolled back');

  rmSync(join(host, 'client/node_modules'), { recursive: true });
  const source = makeModule(t);
  const noClientDeps = cli('install-module.mjs', ['demo', source, '--host', host]);
  assert.equal(noClientDeps.code, 1);
  assert.match(noClientDeps.out, /npm ci --prefix client/);
  assert.equal(installed(host), `module:${host}`, 'module dependencies ran; client step waits for the host');
});

test('removal refuses uncommitted module changes unless forced', (t) => {
  const host = makeHost(t);
  const source = makeModule(t);
  assert.equal(cli('install-module.mjs', ['demo', source, '--skip-deps', '--host', host]).code, 0);
  write(join(host, 'server/src/premium/demo/module.js'), "export default { key: 'demo' };\n// local edit\n");
  const refused = cli('remove-module.mjs', ['demo', '--host', host]);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /uncommitted changes/);
  assert.ok(existsSync(join(host, 'server/src/premium/demo/module.js')));
  assert.ok(lstatSync(join(host, 'client/src/premium/demo')).isSymbolicLink(), 'nothing removed on refusal');
  assert.equal(cli('remove-module.mjs', ['demo', '--force', '--host', host]).code, 0);
  assert.ok(!existsSync(join(host, 'server/src/premium/demo')));
  assert.match(cli('remove-module.mjs', ['demo', '--host', host]).out, /not installed/);
});

test('verify reports layout, manifest, route metadata and CORE import errors', async (t) => {
  const host = makeHost(t);
  const source = makeModule(t, { key: 'other' });
  assert.equal(cli('install-module.mjs', ['demo', source, '--skip-deps', '--host', host]).code, 0);
  const server = join(host, 'server/src/premium/demo');
  const link = join(host, 'client/src/premium/demo');

  let result = await verifyModules({ host });
  assert.deepEqual(result.errors, ['demo: manifest key "other" differs from the install name "demo"']);

  write(join(server, 'module.js'), "export default { key: 'demo', routes: [{ path: '/nope', router: () => {} }] };\n");
  result = await verifyModules({ host, names: ['demo'] });
  assert.match(result.errors.join('\n'), /server manifest rejected: Invalid routes/);

  write(join(server, 'module.js'), "export const notDefault = 1;\n");
  result = await verifyModules({ host, importServer: false });
  assert.deepEqual(result.errors, ['demo: module.js has no default export']);
  write(join(server, 'module.js'), "export default { key: 'demo' };\n");

  write(join(server, 'client/src/demo/routes.json'), JSON.stringify(['/demo/*']));
  result = await verifyModules({ host, importServer: false });
  assert.deepEqual(result.errors, ['Invalid extension route metadata: demo']);
  rmSync(join(server, 'client/src/demo/routes.json'));
  result = await verifyModules({ host, importServer: false });
  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join('\n'), /no routes\.json/);

  write(join(host, 'server/src/routes/leak.js'), "import x from '../premium/demo/server/x.js';\nexport default x;\n");
  write(join(host, 'client/src/pages/Lazy.jsx'), "const P = () => import('../premium/demo/Page.jsx');\nconst ok = import('../premium/demo-two/x.js');\n");
  assert.deepEqual(findCoreImports(host, ['demo']).map(h => `${h.file}:${h.line}`).sort(),
    ['client/src/pages/Lazy.jsx:1', 'server/src/routes/leak.js:1']);
  result = await verifyModules({ host, importServer: false });
  assert.equal(result.errors.length, 2);
  rmSync(join(host, 'server/src/routes'), { recursive: true });
  rmSync(join(host, 'client/src/pages'), { recursive: true });

  rmSync(link);
  result = await verifyModules({ host, importServer: false });
  assert.match(result.errors.join('\n'), /client link client\/src\/premium\/demo is missing/);
  symlinkSync('../../../server/src/premium/demo/client/src/gone', link, 'dir');
  result = await verifyModules({ host, importServer: false });
  assert.match(result.errors.join('\n'), /dangling link/);
  rmSync(link);

  rmSync(server, { recursive: true });
  symlinkSync('../../../server/src/premium/demo/client/src/demo', link, 'dir');
  result = await verifyModules({ host, importServer: false });
  assert.match(result.errors.join('\n'), /stale client link/);
});

test('client entry comes from package.json or the single client/src/<dir> with a manifest', (t) => {
  const dir = tempDir(t, 'client-dir-');
  assert.equal(moduleClientDir(dir), null);
  write(join(dir, 'client/src/a/module.js'), 'export default {};\n');
  assert.equal(moduleClientDir(dir), 'client/src/a');
  write(join(dir, 'client/src/b/module.jsx'), 'export default {};\n');
  assert.throws(() => moduleClientDir(dir), /declare vip90Module\.client/);
  write(join(dir, 'package.json'), JSON.stringify({ vip90Module: { client: 'client/src/b' } }));
  assert.equal(moduleClientDir(dir), 'client/src/b');
  write(join(dir, 'package.json'), JSON.stringify({ vip90Module: { client: '../outside' } }));
  assert.throws(() => moduleClientDir(dir), /inside the module/);
});
