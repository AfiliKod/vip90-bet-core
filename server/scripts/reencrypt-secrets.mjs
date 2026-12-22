#!/usr/bin/env node
/**
 * Moves stored AES-256-GCM secrets to the current keyring key (`OPERATOR_SECRET_CURRENT_KEY_ID`,
 * `utils/secretKeyring.js`; docs/product/02-yapilandirma.md).
 *
 *   node server/scripts/reencrypt-secrets.mjs            # dry run (default): counts only, writes nothing
 *   node server/scripts/reencrypt-secrets.mjs --commit   # re-encrypts and writes
 *
 * Scope: `users.twoFactorSecret`, `users.twoFactorBackupCodes`, `staffaccounts.twoFactor.secretEnc`, and every
 * `settings.value` that is an encrypted payload (panel-saved provider secrets, KYC secrets, Twilio token,
 * wallet screening credentials, partner integration credentials). A value is rewritten only after it decrypted
 * (GCM-authenticated) with the key it names, and only if it is still the value that was read (conditional
 * update), so a value changed meanwhile is left alone. Already-current values are skipped, so the script can
 * be re-run safely. Values are never printed: only ids, key ids and counts.
 *
 * Not covered: collections of optional private add-ons (such as the in-house provider's operator API secrets),
 * which CORE does not import; re-encrypt them before removing an old key from the keyring.
 *
 * Needs OPERATOR_SECRET_KEYRING and OPERATOR_SECRET_CURRENT_KEY_ID, and the old keys (the legacy key and every
 * id still in use) until the dry run reports nothing left to move.
 */
import './lib/env.mjs';
import { pathToFileURL } from 'node:url';
import { parseKeyring } from '../src/utils/secretKeyring.js';
import { reencryptRecords } from '../src/utils/secretReencrypt.js';
import { readSecretSync } from '../src/config/secrets.js';

/** Builds the keyring from the environment or credential files (`SECRETS_DIR` / `$CREDENTIALS_DIRECTORY`). */
export function keyringFromEnv(env = process.env, deps = {}) {
  return parseKeyring({
    legacyKey: readSecretSync('OPERATOR_SECRET_ENCRYPTION_KEY', env, deps),
    keyring: readSecretSync('OPERATOR_SECRET_KEYRING', env, deps),
    currentKeyId: env.OPERATOR_SECRET_CURRENT_KEY_ID,
  });
}

export async function runReencryptSecrets({ dryRun = true, env = process.env, deps = {}, logger = console } = {}) {
  const ring = keyringFromEnv(env, deps);
  const [{ default: User }, { default: StaffAccount }, { default: Setting }] = await Promise.all([
    import('../src/models/User.js'),
    import('../src/models/StaffAccount.js'),
    import('../src/models/Setting.js'),
  ]);

  const [users, staff, settings] = await Promise.all([
    User.collection.find(
      { $or: [{ twoFactorSecret: { $type: 'string', $ne: '' } }, { twoFactorBackupCodes: { $type: 'string', $ne: '' } }] },
      { projection: { twoFactorSecret: 1, twoFactorBackupCodes: 1 } },
    ).toArray(),
    StaffAccount.collection.find(
      { 'twoFactor.secretEnc': { $type: 'string', $ne: '' } },
      { projection: { 'twoFactor.secretEnc': 1 } },
    ).toArray(),
    Setting.collection.find(
      { value: { $type: 'string', $ne: '' } },
      { projection: { key: 1, value: 1 } },
    ).toArray(),
  ]);

  const records = [
    ...users.flatMap((u) => ['twoFactorSecret', 'twoFactorBackupCodes']
      .filter((f) => typeof u[f] === 'string' && u[f])
      .map((f) => ({ collection: 'users', id: String(u._id), field: f, value: u[f], _id: u._id }))),
    ...staff
      .filter((s) => typeof s.twoFactor?.secretEnc === 'string' && s.twoFactor.secretEnc)
      .map((s) => ({ collection: 'staffaccounts', id: String(s._id), field: 'twoFactor.secretEnc', value: s.twoFactor.secretEnc, _id: s._id })),
    ...settings.map((s) => ({ collection: 'settings', id: s.key, field: 'value', value: s.value, _id: s._id })),
  ];

  const collections = {
    users: User.collection,
    staffaccounts: StaffAccount.collection,
    settings: Setting.collection,
  };

  const write = async (rec, value) => {
    const coll = collections[rec.collection];
    const res = await coll.updateOne({ _id: rec._id, [rec.field]: rec.value }, { $set: { [rec.field]: value } });
    return res.matchedCount === 1;
  };

  return reencryptRecords(records, ring, { dryRun, write, logger });
}

async function main() {
  const commit = process.argv.includes('--commit');
  const { default: mongoose } = await import('mongoose');
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const summary = await runReencryptSecrets({ dryRun: !commit });
    console.log(`[reencrypt-secrets] ${commit ? 'committed' : 'dry run, nothing written'}: ${JSON.stringify(summary)}`);
    if (summary.undecryptable) process.exitCode = 2;
  } finally {
    await mongoose.disconnect();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(`[reencrypt-secrets] ${e.message}`); process.exit(1); });
}
