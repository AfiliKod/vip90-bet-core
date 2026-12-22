/**
 * The secrets step of the CORE server boot (`server/src/bootSecrets.js` runs it right after `dotenv/config`):
 *
 * 1. One source per secret name (`checkManagedSecrets`): any CORE secret set in both `env` and a credential
 *    file (`SECRETS_DIR` / systemd `$CREDENTIALS_DIRECTORY`), or an unreadable / relative credentials directory,
 *    stops the boot.
 * 2. Credential file permissions (`readCredentialFile`): checked now rather than on first use; accepts 0400,
 *    0440 (systemd `LoadCredential=`), 0600, 0640 and refuses world-accessible, group-writable, or executable
 *    files.
 * 3. Production guard (`checkWalletKeyPolicy`): in `NODE_ENV=production`, plaintext `CRYPTO_SEED_PHRASE` or
 *    `HOT_WALLET_PRIVATE_KEY` in the environment stops the boot unless `ALLOW_PLAINTEXT_WALLET_KEYS=1` (loud
 *    warning on every boot). Other CORE secrets held in `env` in production are logged as warnings.
 * 4. Keyring validation (`parseKeyring`): a malformed `OPERATOR_SECRET_ENCRYPTION_KEY`, `OPERATOR_SECRET_KEYRING`,
 *    duplicate key material, or unknown `OPERATOR_SECRET_CURRENT_KEY_ID` fails here instead of on first 2FA login.
 *
 * Pure apart from the injected logger and `secrets.js` deps.
 */
import { credentialsDir, readCredentialFile, readSecretSync } from './secrets.js';
import { parseKeyring } from '../utils/secretKeyring.js';
import {
  breakGlassWarning,
  checkManagedSecrets,
  checkWalletKeyPolicy,
  recordWalletKeyPolicy,
  secretPosture,
} from './secretPolicy.js';

/**
 * @param {Record<string, string|undefined>} [env]
 * @param {{ logger?: Pick<Console, 'warn'|'error'|'info'>, deps?: object }} [opts]
 * @returns {Promise<{ production: boolean, breakGlass: boolean, plaintextKeys: string[], warnings: string[], currentKeyId: string|null }>}
 * @throws when the policy or keyring validation refuses the start
 */
export async function bootSecrets(env = process.env, { logger = console, deps = {} } = {}) {
  const sources = checkManagedSecrets(env, deps);
  // Credential files are checked (regular file, mode 0400/0440/0600/0640) at boot rather than at first use.
  for (const [name, source] of Object.entries(sources)) {
    if (source === 'file') readCredentialFile(credentialsDir(env), name, deps);
  }
  const result = recordWalletKeyPolicy(checkWalletKeyPolicy({ env, sources }));
  if (result.breakGlass) logger.error(breakGlassWarning(result.plaintextKeys));
  const { warnings } = secretPosture(env, deps);
  const rest = warnings.filter((w) => !w.startsWith('break-glass'));
  for (const w of rest) logger.warn(`[secrets] ${w}`);
  // A malformed keyring (bad id, short key, duplicate key, unknown current id) fails here, not at first 2FA login.
  const ring = parseKeyring({
    legacyKey: readSecretSync('OPERATOR_SECRET_ENCRYPTION_KEY', env, deps),
    keyring: readSecretSync('OPERATOR_SECRET_KEYRING', env, deps),
    currentKeyId: env.OPERATOR_SECRET_CURRENT_KEY_ID,
  });
  if (ring.currentId) logger.info(`[secrets] OPERATOR_SECRET_* keyring: new values use key id ${ring.currentId}`);
  return { ...result, warnings: rest, currentKeyId: ring.currentId };
}
