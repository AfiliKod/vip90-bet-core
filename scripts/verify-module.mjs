#!/usr/bin/env node
/**
 * Checks the layout of installed product modules (all of them when no name is given):
 * server manifest (default export, CORE contract, key = install name), client link and
 * manifest, routes.json, and that no CORE file imports a module's internals.
 *
 *   node scripts/verify-module.mjs [<name>…] [--no-import]
 *
 * --no-import checks the server manifest statically (no module code is evaluated, so the
 * module's dependencies need not be installed). Exit code 1 on any error.
 */
import { resolve } from 'node:path';
import { parseArgs, runCli, verifyModules } from './lib/productModules.mjs';

const USAGE = 'Usage: node scripts/verify-module.mjs [<name>…] [--no-import] [--host <dir>]';

runCli(async () => {
  const options = parseArgs(process.argv.slice(2), { flags: ['no-import', 'help'], values: ['host'] });
  if (options.help) { console.log(USAGE); return 0; }
  const { modules, errors, warnings } = await verifyModules({
    ...(options.host && { host: resolve(options.host) }), names: options._, importServer: !options['no-import'],
  });
  if (!modules.length) console.log('[module] no product modules installed (CORE-only)');
  for (const warning of warnings) console.warn(`[module] warning: ${warning}`);
  for (const error of errors) console.error(`[module] error: ${error}`);
  if (errors.length) return 1;
  if (modules.length) console.log(`[module] OK: ${modules.join(', ')}`);
  return 0;
});
