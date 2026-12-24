#!/usr/bin/env node
/**
 * Reverses scripts/install-module.mjs: removes client/src/premium/<name> and
 * server/src/premium/<name> (deinitialising it when it is a git submodule).
 * Refuses a module checkout with uncommitted changes unless --force is given.
 *
 *   node scripts/remove-module.mjs <name> [--force]
 *
 * Rebuild the client and restart the server afterwards.
 */
import { resolve } from 'node:path';
import { ModuleError, parseArgs, removeModule, runCli } from './lib/productModules.mjs';

const USAGE = 'Usage: node scripts/remove-module.mjs <name> [--force] [--host <dir>]';

runCli(() => {
  const options = parseArgs(process.argv.slice(2), { flags: ['force', 'help'], values: ['host'] });
  if (options.help) { console.log(USAGE); return 0; }
  const [name, extra] = options._;
  if (!name || extra) throw new ModuleError(USAGE);
  removeModule({ ...(options.host && { host: resolve(options.host) }), name, force: !!options.force });
  return 0;
});
