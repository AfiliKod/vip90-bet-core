import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Shipped policy data (T2.3, ADR D6): the platform default and one file per
 * jurisdiction under `policies/jurisdictions/`. Code never branches on a
 * jurisdiction; adding a jurisdiction means adding a JSON file (or writing a
 * policy through the platform API).
 */
export const POLICY_DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), 'policies');

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

let platformDefault = null;

/** The platform default policy shipped with CORE (cached; treat as read-only). */
export function loadPlatformDefault(dir = POLICY_DATA_DIR) {
  if (dir !== POLICY_DATA_DIR) return readJson(join(dir, 'platform-default.json'));
  platformDefault ??= Object.freeze(readJson(join(dir, 'platform-default.json')));
  return platformDefault;
}

/** Every shipped jurisdiction policy, sorted by file name. */
export function loadJurisdictionPolicies(dir = POLICY_DATA_DIR) {
  const jdir = join(dir, 'jurisdictions');
  let files = [];
  try {
    files = readdirSync(jdir).filter((f) => f.endsWith('.json')).sort();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return files.map((f) => {
    const data = readJson(join(jdir, f));
    if (!data?.jurisdiction?.code || !data?.jurisdiction?.name || !data.rules) {
      throw new Error(`Invalid jurisdiction policy file: ${f}`);
    }
    return data;
  });
}
