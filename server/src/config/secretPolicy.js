/**
 * Production policy for CORE-owned secrets (docs/product/02-yapilandirma.md).
 *
 * Scope: covers only secrets owned by CORE:
 * - Custodial crypto wallet keys (`CRYPTO_SEED_PHRASE`, `HOT_WALLET_PRIVATE_KEY`): in production
 *   (`NODE_ENV=production`) a plaintext value in the environment stops the server at boot. Move each key
 *   into a credential file under `SECRETS_DIR` or systemd `LoadCredential=` (`$CREDENTIALS_DIRECTORY`,
 *   mode 0400 or 0440). Emergency break-glass: `ALLOW_PLAINTEXT_WALLET_KEYS=1` (logs a loud banner on
 *   every boot and appears under `secrets.breakGlass` in `GET /api/admin/health`).
 * - Operator secret encryption keyring (`OPERATOR_SECRET_ENCRYPTION_KEY`, `OPERATOR_SECRET_KEYRING`) and
 *   JWT signing keys (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_STAFF_SECRET`, `JWT_STAFF_REFRESH_SECRET`):
 *   single-source enforced (`env` OR `file`, never both) and credential file permissions verified at boot;
 *   in production a plaintext value in `env` is logged as a warning and reported under `secrets.warnings`
 *   in `GET /api/admin/health` (without refusing boot).
 *
 * Non-custodial chain signing keys (`NC_SERVER_SIGNER_KEY`, `NC_COMPLIANCE_SIGNER_KEY`, `NC_RELAYER_KEY`,
 * `NC_REWARDER_KEY`) and AWS KMS signer backends (`NC_KEY_BACKEND=kms`) belong to the optional NC product
 * module, not CORE, and are intentionally excluded from this policy.
 *
 * Pure: no external package imports, no I/O except through `secrets.js` (injectable `fs`).
 */
import { describeSecretSources, isProduction } from './secrets.js';

/** Custodial TRON/USDT hot wallet secrets owned by CORE (`services/cryptoService.js`). */
export const WALLET_SECRET_NAMES = Object.freeze([
  'CRYPTO_SEED_PHRASE',
  'HOT_WALLET_PRIVATE_KEY',
]);

/** The `OPERATOR_SECRET_*` AES-256-GCM keyring keys (`utils/secretKeyring.js`). */
export const OPERATOR_SECRET_NAMES = Object.freeze([
  'OPERATOR_SECRET_ENCRYPTION_KEY',
  'OPERATOR_SECRET_KEYRING',
]);

/** Player and staff JWT signing secrets owned by CORE. */
export const JWT_SECRET_NAMES = Object.freeze([
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'JWT_STAFF_SECRET',
  'JWT_STAFF_REFRESH_SECRET',
]);

/** Every CORE-owned secret whose source is enforced (one source per name) and reported on admin health. */
export const MANAGED_SECRET_NAMES = Object.freeze([
  ...WALLET_SECRET_NAMES,
  ...OPERATOR_SECRET_NAMES,
  ...JWT_SECRET_NAMES,
]);

export const BREAK_GLASS_VAR = 'ALLOW_PLAINTEXT_WALLET_KEYS';

export function breakGlassEnabled(env = process.env) {
  return ['1', 'true', 'yes'].includes(String(env[BREAK_GLASS_VAR] ?? '').trim().toLowerCase());
}

/**
 * Checks CORE's custodial wallet keys against the production plaintext guard.
 *
 * @param {object} [opts]
 * @param {Record<string, string|undefined>} [opts.env]
 * @param {Record<string, string|null>} [opts.sources] — from `describeSecretSources`; without it every key
 *   set in `env` counts as coming from the environment
 * @returns {{ production: boolean, breakGlass: boolean, plaintextKeys: string[] }}
 * @throws in production when a wallet key is a plaintext env var and break-glass is off
 */
export function checkWalletKeyPolicy({ env = process.env, sources } = {}) {
  const production = isProduction(env);
  const plaintextKeys = [];
  for (const name of WALLET_SECRET_NAMES) {
    const value = String(env[name] ?? '').trim();
    if (!value) continue;
    if ((sources?.[name] ?? 'env') === 'env') plaintextKeys.push(name);
  }
  const breakGlass = breakGlassEnabled(env);
  if (production && plaintextKeys.length && !breakGlass) {
    throw new Error(
      `refusing to start: NODE_ENV=production and ${plaintextKeys.join(', ')} `
      + `${plaintextKeys.length > 1 ? 'are plaintext wallet secrets' : 'is a plaintext wallet secret'} `
      + 'in the environment. Move them to credential files in SECRETS_DIR or systemd LoadCredential= '
      + '($CREDENTIALS_DIRECTORY, mode 0400 or 0440); see docs/product/02-yapilandirma.md. '
      + `Emergency only: ${BREAK_GLASS_VAR}=1.`,
    );
  }
  return { production, breakGlass: production && breakGlass && plaintextKeys.length > 0, plaintextKeys };
}

/**
 * Boot-time consistency of CORE's managed secrets: none set in more than one place (`env` + `file`),
 * and the credentials directory must be readable (and absolute when set).
 *
 * @param {Record<string, string|undefined>} [env]
 * @param {object} [deps] — `secrets.js` deps (`fs`)
 * @returns {Record<string, 'env'|'file'|null>}
 * @throws with every problem found
 */
export function checkManagedSecrets(env = process.env, deps = {}) {
  const sources = describeSecretSources(MANAGED_SECRET_NAMES, env, deps);
  const problems = [];
  const conflicts = Object.keys(sources).filter((n) => sources[n] === 'conflict');
  if (conflicts.length) {
    problems.push(`set in more than one place (keep exactly one source): ${conflicts.join(', ')}`);
  }
  const unreadable = Object.keys(sources).filter((n) => sources[n] === 'unreadable');
  if (unreadable.length) {
    problems.push(`the credentials directory cannot be read for ${unreadable.join(', ')}`);
  }
  if (problems.length) throw new Error(`refusing to start: ${problems.join('; ')}`);
  return sources;
}

/** Loud boot warning while break-glass lets plaintext wallet secrets through in production. */
export function breakGlassWarning(plaintextKeys) {
  const bar = '!'.repeat(100);
  return [
    bar,
    `!! [secrets] BREAK-GLASS: ${BREAK_GLASS_VAR}=1 — plaintext wallet secret(s) in the environment: ${plaintextKeys.join(', ')}`,
    '!! Anyone who can read the env file or this process environment can spend from the hot wallet.',
    '!! Move the secrets to credential files (SECRETS_DIR / systemd LoadCredential) and remove the flag.',
    bar,
  ].join('\n');
}

// --- Posture (shown on GET /api/admin/health; names and sources only, never values) --------------------

let lastCheck = null;

/** Keeps the boot result so the admin health endpoint can report it. */
export function recordWalletKeyPolicy(result) {
  lastCheck = { ...result, checkedAt: new Date().toISOString() };
  return lastCheck;
}

/**
 * Secret posture without values: production flag, break-glass state, source of each CORE secret,
 * and warnings (env-held CORE secrets in production, conflicts, unreadable credentials directory).
 */
export function secretPosture(env = process.env, deps = {}) {
  const production = isProduction(env);
  const sources = describeSecretSources(MANAGED_SECRET_NAMES, env, deps);
  const warnings = [];
  if (production) {
    const inEnv = Object.entries(sources)
      .filter(([name, s]) => s === 'env' && !WALLET_SECRET_NAMES.includes(name))
      .map(([n]) => n);
    if (inEnv.length) warnings.push(`plaintext in the environment: ${inEnv.join(', ')}`);
  }
  for (const [name, s] of Object.entries(sources)) {
    if (s === 'conflict') warnings.push(`${name} is set in more than one place`);
    if (s === 'unreadable') warnings.push(`${name}: the credentials directory cannot be read`);
  }
  let check;
  try {
    check = checkWalletKeyPolicy({
      env,
      sources: Object.fromEntries(Object.entries(sources).filter(([, s]) => s)),
    });
  } catch {
    check = { production, breakGlass: false, plaintextKeys: [], refused: true };
  }
  if (check.breakGlass) {
    warnings.unshift(`break-glass ${BREAK_GLASS_VAR}=1 is on (plaintext wallet secrets: ${check.plaintextKeys.join(', ')})`);
  }
  return {
    production,
    breakGlass: { enabled: Boolean(check.breakGlass), keys: check.breakGlass ? check.plaintextKeys : [] },
    sources,
    warnings,
    bootCheck: lastCheck,
  };
}
