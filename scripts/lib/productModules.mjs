/**
 * Install, remove and verify separately versioned product modules
 * (`docs/product/13-product-module-api.md`). Generic: nothing here knows a
 * particular module. A module describes itself in its own `package.json`:
 *
 *   "vip90Module": { "client": "client/src/<dir>" }   optional client entry directory
 *   "scripts": { "module:install": "…", "client:install": "…" }   optional install steps
 *
 * Layout produced by `installModule`:
 *   server/src/premium/<name>/            module checkout (git clone, git submodule or copy)
 *   client/src/premium/<name> → ../../../server/src/premium/<name>/<client dir>   relative symlink
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const MODULE_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const EXCLUDE_MARK = '# product module (scripts/install-module.mjs):';
const CLIENT_ENTRIES = ['module.js', 'module.jsx'];

export class ModuleError extends Error {}

export function assertModuleName(name) {
  if (typeof name !== 'string' || !MODULE_NAME_RE.test(name)) {
    throw new ModuleError(`Invalid module name "${name}": use lowercase letters, digits and hyphens (the manifest key).`);
  }
}

export function modulePaths(host, name) {
  return {
    server: join(host, 'server/src/premium', name),
    client: join(host, 'client/src/premium', name),
    serverRel: `server/src/premium/${name}`,
    clientRel: `client/src/premium/${name}`,
  };
}

function lexists(path) {
  try { lstatSync(path); return true; } catch { return false; }
}

function run(command, args, { cwd, env = process.env, capture = false } = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
  if (result.error) throw new ModuleError(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = capture && result.stderr ? `: ${result.stderr.trim()}` : '';
    throw new ModuleError(`${command} ${args.join(' ')} failed (exit ${result.status})${detail}`);
  }
  return capture ? result.stdout.trim() : '';
}

const git = (cwd, args, options = {}) => run('git', args, { cwd, capture: true, ...options });

function isGitWorkTree(dir) {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' });
  return result.status === 0 && realpathSync(result.stdout.trim()) === realpathSync(dir);
}

function readPackage(moduleDir) {
  const file = join(moduleDir, 'package.json');
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new ModuleError(`${file} is not valid JSON: ${error.message}`); }
}

/** The module's client entry directory (relative to the module root), or null for a server-only module. */
export function moduleClientDir(moduleDir) {
  const declared = readPackage(moduleDir)?.vip90Module?.client;
  if (declared !== undefined) {
    if (typeof declared !== 'string' || !declared || isAbsolute(declared)) {
      throw new ModuleError('package.json vip90Module.client must be a relative directory');
    }
    const dir = resolve(moduleDir, declared);
    if (relative(moduleDir, dir).startsWith('..')) throw new ModuleError('vip90Module.client must stay inside the module');
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new ModuleError(`vip90Module.client directory not found: ${declared}`);
    return relative(moduleDir, dir).split(sep).join('/');
  }
  const base = join(moduleDir, 'client/src');
  if (!existsSync(base)) return null;
  const found = readdirSync(base, { withFileTypes: true })
    .filter(e => e.isDirectory() && CLIENT_ENTRIES.some(f => existsSync(join(base, e.name, f))))
    .map(e => `client/src/${e.name}`);
  if (found.length > 1) throw new ModuleError(`Several client entries (${found.join(', ')}); declare vip90Module.client in package.json`);
  return found[0] ?? null;
}

/* ── .git/info/exclude: keep installed modules out of the host's commits ───────── */

function excludeFile(host) {
  if (!isGitWorkTree(host)) return null;
  const path = git(host, ['rev-parse', '--git-path', 'info/exclude']);
  return isAbsolute(path) ? path : join(host, path);
}

function addExcludes(host, name, paths) {
  const file = excludeFile(host);
  if (!file || !paths.length) return;
  removeExcludes(host, name);
  mkdirSync(dirname(file), { recursive: true });
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const block = `${EXCLUDE_MARK} ${name}\n${paths.map(p => `/${p}`).join('\n')}\n`;
  appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${block}`);
}

function removeExcludes(host, name) {
  const file = excludeFile(host);
  if (!file || !existsSync(file)) return;
  const lines = readFileSync(file, 'utf8').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === `${EXCLUDE_MARK} ${name}`) {
      while (i + 1 < lines.length && lines[i + 1].startsWith('/') && !lines[i + 1].startsWith('#')) i++;
      continue;
    }
    out.push(lines[i]);
  }
  writeFileSync(file, out.join('\n'));
}

function isSubmodule(host, serverRel) {
  if (!existsSync(join(host, '.gitmodules'))) return false;
  const result = spawnSync('git', ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], { cwd: host, encoding: 'utf8' });
  return result.status === 0 && result.stdout.split('\n').some(line => line.split(' ')[1] === serverRel);
}

/* ── install ───────────────────────────────────────────────────────────────────── */

function checkoutRef(dir, ref) {
  try { git(dir, ['checkout', '--quiet', '--detach', ref]); }
  catch (first) {
    try { git(dir, ['checkout', '--quiet', '--detach', `origin/${ref}`]); }
    catch { throw first; }
  }
}

/** Runs the module's own install steps; the host client must already have its dependencies. */
export function installModuleDependencies({ host = CORE_ROOT, name, log = console.log }) {
  assertModuleName(name);
  const { server } = modulePaths(host, name);
  if (!existsSync(join(server, 'module.js'))) throw new ModuleError(`${name} is not installed at server/src/premium/${name}`);
  const pkg = readPackage(server);
  if (!pkg) { log(`[module] ${name}: no package.json, no dependencies to install`); return; }
  const scripts = pkg.scripts || {};
  const env = { ...process.env, VIP90_HOST_ROOT: host };
  if (scripts['module:install']) {
    log(`[module] ${name}: npm run module:install`);
    run('npm', ['run', 'module:install'], { cwd: server, env });
  } else if (existsSync(join(server, 'package-lock.json'))) {
    log(`[module] ${name}: npm ci`);
    run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: server, env });
  } else {
    log(`[module] ${name}: npm install`);
    run('npm', ['install', '--no-audit', '--no-fund'], { cwd: server, env });
  }
  if (moduleClientDir(server) && scripts['client:install']) {
    if (!existsSync(join(host, 'client/node_modules'))) {
      throw new ModuleError(`${name}: install the host client dependencies first (npm ci --prefix client), then rerun: node scripts/install-module.mjs ${name} --deps`);
    }
    log(`[module] ${name}: npm run client:install`);
    run('npm', ['run', 'client:install'], { cwd: server, env });
  }
}

/**
 * @param {{ host?: string, name: string, source: string, ref?: string, submodule?: boolean,
 *   skipDeps?: boolean, log?: Function }} options
 * @returns {{ server: string, client: string|null, commit: string|null }}
 */
export function installModule({ host = CORE_ROOT, name, source, ref, submodule = false, skipDeps = false, log = console.log }) {
  assertModuleName(name);
  if (!source) throw new ModuleError('A module source (git URL or local directory) is required');
  const paths = modulePaths(host, name);
  if (lexists(paths.server)) throw new ModuleError(`${paths.serverRel} already exists; remove it first (node scripts/remove-module.mjs ${name})`);
  if (lexists(paths.client)) throw new ModuleError(`${paths.clientRel} already exists; remove it first`);

  const localDir = existsSync(source) && statSync(source).isDirectory() ? resolve(source) : null;
  const gitSource = !localDir || existsSync(join(localDir, '.git'));
  if (!gitSource && (ref || submodule)) throw new ModuleError('--ref and --submodule need a git repository as the source');
  if (submodule && !isGitWorkTree(host)) throw new ModuleError('--submodule needs the host to be a git checkout');

  mkdirSync(dirname(paths.server), { recursive: true });
  const fileProtocol = localDir ? ['-c', 'protocol.file.allow=always'] : [];
  try {
    if (submodule) {
      log(`[module] ${name}: git submodule add ${localDir ? '<local repository>' : source}`);
      git(host, [...fileProtocol, 'submodule', 'add', '--force', '--name', paths.serverRel, localDir ?? source, paths.serverRel]);
    } else if (gitSource) {
      log(`[module] ${name}: git clone ${localDir ? '<local repository>' : source}`);
      git(host, ['clone', '--quiet', localDir ?? source, paths.serverRel]);
    } else {
      log(`[module] ${name}: copy ${localDir}`);
      cpSync(localDir, paths.server, {
        recursive: true,
        filter: src => !['node_modules', '.git'].includes(basename(src)),
      });
    }
    if (ref) { checkoutRef(paths.server, ref); log(`[module] ${name}: checked out ${ref}`); }
    if (!existsSync(join(paths.server, 'module.js'))) {
      throw new ModuleError(`${name}: the source has no module.js at its root; it is not a product module`);
    }
    const clientDir = moduleClientDir(paths.server);
    if (clientDir) {
      mkdirSync(dirname(paths.client), { recursive: true });
      symlinkSync(relative(dirname(paths.client), join(paths.server, clientDir)), paths.client, 'dir');
      log(`[module] ${name}: linked ${paths.clientRel} → ${paths.serverRel}/${clientDir}`);
    }
    addExcludes(host, name, [...(submodule ? [] : [paths.serverRel]), ...(clientDir ? [paths.clientRel] : [])]);
  } catch (error) {
    try { removeModule({ host, name, force: true, log: () => {} }); } catch { /* best effort */ }
    throw error;
  }

  if (skipDeps) log(`[module] ${name}: dependencies skipped (--skip-deps); later run: node scripts/install-module.mjs ${name} --deps`);
  else installModuleDependencies({ host, name, log });

  const commit = gitSource ? git(paths.server, ['rev-parse', 'HEAD']) : null;
  const clientDir = moduleClientDir(paths.server);
  log(`[module] ${name}: installed${commit ? ` at ${commit}` : ''}. Rebuild the client (npm run build --prefix client), grant the "${name}" entitlement to the tenants that use it and restart the server.`);
  return { server: paths.server, client: clientDir ? paths.client : null, commit };
}

/* ── remove ────────────────────────────────────────────────────────────────────── */

/** @param {{ host?: string, name: string, force?: boolean, log?: Function }} options */
export function removeModule({ host = CORE_ROOT, name, force = false, log = console.log }) {
  assertModuleName(name);
  const paths = modulePaths(host, name);
  const hasServer = lexists(paths.server);
  const hasClient = lexists(paths.client);
  if (!hasServer && !hasClient) throw new ModuleError(`${name} is not installed`);

  if (hasClient && !lstatSync(paths.client).isSymbolicLink() && !force) {
    throw new ModuleError(`${paths.clientRel} is not a symlink created by install-module; remove it by hand or pass --force`);
  }
  const submodule = hasServer && isSubmodule(host, paths.serverRel);
  if (hasServer && !force && existsSync(join(paths.server, '.git'))) {
    const dirty = git(paths.server, ['status', '--porcelain']);
    if (dirty) throw new ModuleError(`${paths.serverRel} has uncommitted changes; commit/push them or pass --force:\n${dirty}`);
  }

  if (hasClient) { rmSync(paths.client, { recursive: true, force: true }); log(`[module] ${name}: removed ${paths.clientRel}`); }
  if (submodule) {
    git(host, ['submodule', 'deinit', '--force', '--', paths.serverRel]);
    git(host, ['rm', '--quiet', '--force', '--', paths.serverRel]);
    const modulesDir = git(host, ['rev-parse', '--git-path', `modules/${paths.serverRel}`]);
    rmSync(isAbsolute(modulesDir) ? modulesDir : join(host, modulesDir), { recursive: true, force: true });
    log(`[module] ${name}: removed submodule ${paths.serverRel} (commit the .gitmodules change)`);
  } else if (hasServer) {
    rmSync(paths.server, { recursive: true, force: true });
    log(`[module] ${name}: removed ${paths.serverRel}`);
  }
  removeExcludes(host, name);
  log(`[module] ${name}: rebuild the client (npm run build --prefix client) and restart the server. Tenant entitlements naming "${name}" no longer change product mode.`);
}

/* ── verify ────────────────────────────────────────────────────────────────────── */

const SOURCE_DIRS = ['server/src', 'server/scripts', 'server/migrations', 'client/src', 'client/scripts', 'shared', 'scripts', 'console/src'];
const SOURCE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);
const SPECIFIER_RE = /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]/g;

function* coreSourceFiles(host) {
  const premium = new Set([join(host, 'server/src/premium'), join(host, 'client/src/premium')]);
  const stack = SOURCE_DIRS.map(d => join(host, d)).filter(existsSync);
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'dev-dist'].includes(entry.name) && !premium.has(path)) stack.push(path);
      } else if (entry.isFile() && SOURCE_EXT.has(extname(entry.name))) {
        yield path;
      }
    }
  }
}

/** CORE files (outside the premium directories) that import a module by path. */
export function findCoreImports(host, names) {
  const patterns = names.map(name => [name, new RegExp(`(^|/)premium/${name}(/|$)`)]);
  const hits = [];
  for (const file of coreSourceFiles(host)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(SPECIFIER_RE)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      for (const [name, re] of patterns) {
        if (re.test(specifier)) {
          const line = source.slice(0, match.index).split('\n').length;
          hits.push({ name, file: relative(host, file).split(sep).join('/'), line, specifier });
        }
      }
    }
  }
  return hits;
}

/** Names of installed manifest modules and client links. */
export function installedModuleNames(host) {
  const names = new Set();
  const serverRoot = join(host, 'server/src/premium');
  if (existsSync(serverRoot)) {
    for (const e of readdirSync(serverRoot, { withFileTypes: true })) {
      if (e.isDirectory() && existsSync(join(serverRoot, e.name, 'module.js'))) names.add(e.name);
    }
  }
  const clientRoot = join(host, 'client/src/premium');
  if (existsSync(clientRoot)) for (const name of readdirSync(clientRoot)) names.add(name);
  return [...names].sort();
}

const hasDefaultExport = file => /\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b/.test(readFileSync(file, 'utf8'));

/**
 * @param {{ host?: string, names?: string[], importServer?: boolean }} options
 * @returns {Promise<{ modules: string[], errors: string[], warnings: string[] }>}
 */
export async function verifyModules({ host = CORE_ROOT, names, importServer = true } = {}) {
  const modules = names?.length ? names : installedModuleNames(host);
  const errors = [];
  const warnings = [];
  const { createExtensionRegistry } = await import(pathToFileURL(join(CORE_ROOT, 'server/src/extensions/registry.js')).href);
  const { extensionRoutePatterns } = await import(pathToFileURL(join(CORE_ROOT, 'client/scripts/emit-route-manifest.mjs')).href);

  for (const name of modules) {
    try { assertModuleName(name); } catch (error) { errors.push(error.message); continue; }
    const paths = modulePaths(host, name);
    const entry = join(paths.server, 'module.js');
    if (!existsSync(entry)) {
      errors.push(lexists(paths.client)
        ? `${name}: ${paths.clientRel} exists but ${paths.serverRel}/module.js does not (stale client link)`
        : `${name}: ${paths.serverRel}/module.js not found`);
      continue;
    }

    // Server manifest: CORE's own contract checks, and the key must match the install name.
    if (!hasDefaultExport(entry)) errors.push(`${name}: module.js has no default export`);
    else if (importServer) {
      try {
        // The query re-evaluates an edited manifest when one process verifies twice.
        const { default: manifest } = await import(`${pathToFileURL(entry).href}?mtime=${statSync(entry).mtimeMs}`);
        createExtensionRegistry().register(manifest);
        if (manifest.key !== name) errors.push(`${name}: manifest key "${manifest.key}" differs from the install name "${name}"`);
      } catch (error) {
        errors.push(`${name}: server manifest rejected: ${error.message}`);
      }
    }

    // Client entry: declared by the module, linked by the installer.
    let clientDir = null;
    try { clientDir = moduleClientDir(paths.server); } catch (error) { errors.push(`${name}: ${error.message}`); }
    const linked = lexists(paths.client);
    if (!clientDir) {
      if (linked) errors.push(`${name}: ${paths.clientRel} exists but the module declares no client entry`);
      continue;
    }
    if (!linked) { errors.push(`${name}: client link ${paths.clientRel} is missing (expected → ${paths.serverRel}/${clientDir})`); continue; }
    if (!lstatSync(paths.client).isSymbolicLink()) warnings.push(`${name}: ${paths.clientRel} is a copy, not a symlink to the module`);
    if (!existsSync(paths.client)) { errors.push(`${name}: ${paths.clientRel} is a dangling link`); continue; }
    if (realpathSync(paths.client) !== realpathSync(join(paths.server, clientDir))) {
      errors.push(`${name}: ${paths.clientRel} does not point to ${paths.serverRel}/${clientDir}`);
    }
    const clientEntry = CLIENT_ENTRIES.map(f => join(paths.client, f)).find(existsSync);
    if (!clientEntry) errors.push(`${name}: client manifest (module.js / module.jsx) not found in ${paths.clientRel}`);
    else if (!hasDefaultExport(clientEntry)) errors.push(`${name}: client manifest has no default export`);
    if (!existsSync(join(paths.client, 'routes.json'))) {
      warnings.push(`${name}: no routes.json; direct navigation to the module's pages falls back to CORE's 404`);
    }
  }

  // routes.json of every installed client module, with the same rules as the client build.
  try { extensionRoutePatterns(join(host, 'client/src/premium')); }
  catch (error) { errors.push(error.message); }

  // CORE must never import a module's internals; modules plug in through their manifests only.
  for (const hit of findCoreImports(host, modules.filter(n => MODULE_NAME_RE.test(n)))) {
    errors.push(`${hit.name}: CORE file ${hit.file}:${hit.line} imports "${hit.specifier}"`);
  }
  return { modules, errors, warnings };
}

/* ── CLI helpers ───────────────────────────────────────────────────────────────── */

export function parseArgs(argv, { flags = [], values = [] } = {}) {
  const options = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { options._.push(arg); continue; }
    const [key, inline] = arg.slice(2).split(/=(.*)/s);
    if (flags.includes(key)) options[key] = true;
    else if (values.includes(key)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new ModuleError(`--${key} needs a value`);
      options[key] = value;
    } else throw new ModuleError(`Unknown option --${key}`);
  }
  return options;
}

/** Runs a CLI entry; a ModuleError is reported without a stack trace. */
export async function runCli(main) {
  let code;
  try {
    code = (await main()) ?? 0;
  } catch (error) {
    if (!(error instanceof ModuleError)) throw error;
    console.error(`[module] ${error.message}`);
    code = 1;
  }
  // An imported manifest must not keep the process alive; exit explicitly.
  process.exit(code);
}
