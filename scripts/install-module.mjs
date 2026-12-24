#!/usr/bin/env node
/**
 * Mounts a separately versioned product module into this CORE installation
 * (docs/product/13-product-module-api.md, "Installing a module").
 *
 *   node scripts/install-module.mjs <name> <git-url|directory> [--ref <tag|branch|sha>] [--submodule] [--skip-deps]
 *   node scripts/install-module.mjs <name> --deps        # (re)install an installed module's dependencies
 *
 * Places the server entry at server/src/premium/<name>, links client/src/premium/<name>
 * to the module's client entry and runs the module's install scripts. Rebuild the client
 * and restart the server afterwards.
 */
import { resolve } from 'node:path';
import { installModule, installModuleDependencies, ModuleError, parseArgs, runCli } from './lib/productModules.mjs';

const USAGE = `Usage:
  node scripts/install-module.mjs <name> <git-url|directory> [--ref <tag|branch|sha>] [--submodule] [--skip-deps] [--host <dir>]
  node scripts/install-module.mjs <name> --deps [--host <dir>]`;

runCli(() => {
  const options = parseArgs(process.argv.slice(2), { flags: ['submodule', 'skip-deps', 'deps', 'help'], values: ['ref', 'host'] });
  if (options.help) { console.log(USAGE); return 0; }
  const [name, source, extra] = options._;
  if (!name || extra || (options.deps ? source : !source)) throw new ModuleError(USAGE);
  const host = options.host && resolve(options.host);
  if (options.deps) {
    installModuleDependencies({ ...(host && { host }), name });
    return 0;
  }
  installModule({
    ...(host && { host }), name, source, ref: options.ref, submodule: !!options.submodule, skipDeps: !!options['skip-deps'],
  });
  return 0;
});
