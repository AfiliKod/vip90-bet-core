#!/usr/bin/env node
/**
 * Restore a snapshot archive into a fresh local test database.
 *
 * CLI:
 *   node scripts/upgrade-harness/restore.mjs <archive> <targetUri>
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSafeTestUri } from './guard.mjs';
import { restoreDatabase } from './lib/archive.mjs';

/**
 * Restore `archivePath` into `targetUri` after verifying `targetUri` with `guard.mjs`.
 *
 * @param {string} archivePath
 * @param {string} targetUri
 * @param {{ backend?: 'auto'|'cli'|'driver', env?: Record<string, string|undefined> }} [options]
 */
export async function restoreArchive(archivePath, targetUri, options = {}) {
  if (!archivePath) throw new Error('restoreArchive requires an archive path');
  if (!targetUri) throw new Error('restoreArchive requires a target MongoDB URI');
  targetUri = await resolveSafeTestUri(targetUri, options.env ?? process.env);
  return restoreDatabase(archivePath, targetUri, options);
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--driver' && a !== '--cli');
  const backend = process.argv.includes('--driver')
    ? 'driver'
    : process.argv.includes('--cli')
      ? 'cli'
      : 'auto';
  const [archivePath, targetUri] = args;
  if (!archivePath || !targetUri) {
    console.error('Usage: node scripts/upgrade-harness/restore.mjs <archive> <targetUri> [--driver|--cli]');
    process.exit(2);
  }
  try {
    const res = await restoreArchive(path.resolve(archivePath), targetUri, { backend });
    console.log(
      `[upgrade-harness] restored ${res.collections.length} collection(s) into ${res.dbName} (${res.backend})`,
    );
  } catch (err) {
    console.error(`[upgrade-harness] restore failed: ${err?.message || err}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
