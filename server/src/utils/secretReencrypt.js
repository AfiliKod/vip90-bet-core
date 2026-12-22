/**
 * The database-independent part of `server/scripts/reencrypt-secrets.mjs`: walks stored values and re-encrypts
 * those not under the current keyring key (`utils/secretKeyring.js`). Pure; the caller supplies `write`.
 */
import { reencryptStored } from './secretKeyring.js';

/**
 * Plans (dry run) or applies the re-encryption over plain records, independent of the database driver.
 *
 * @param {Array<{ collection: string, id: string, field: string, value: unknown }>} records
 * @param {object} ring — parseKeyring()
 * @param {{ dryRun?: boolean, write?: (rec, newValue) => Promise<boolean>, logger?: Pick<Console, 'log'> }} [opts]
 *   `write` returns whether the conditional update matched
 */
export async function reencryptRecords(records, ring, { dryRun = true, write, logger = console } = {}) {
  if (!ring.currentId) throw new Error('OPERATOR_SECRET_CURRENT_KEY_ID is not set: nothing to re-encrypt to');
  const summary = {
    scanned: 0,
    encrypted: 0,
    current: 0,
    reencrypted: 0,
    wouldReencrypt: 0,
    undecryptable: 0,
    changedMeanwhile: 0,
    byKeyId: {},
  };
  for (const rec of records) {
    summary.scanned += 1;
    const r = reencryptStored(rec.value, ring);
    if (r.status === 'not-encrypted') continue;
    summary.encrypted += 1;
    summary.byKeyId[r.keyId] = (summary.byKeyId[r.keyId] || 0) + 1;
    const where = `${rec.collection}/${rec.id}.${rec.field}`;
    if (r.status === 'current') { summary.current += 1; continue; }
    if (r.status === 'undecryptable') {
      summary.undecryptable += 1;
      logger.log(`[reencrypt-secrets] cannot decrypt ${where} (key id ${r.keyId}): ${r.error}`);
      continue;
    }
    if (dryRun) {
      summary.wouldReencrypt += 1;
      logger.log(`[reencrypt-secrets] dry-run ${where}: ${r.keyId} -> ${ring.currentId}`);
      continue;
    }
    const matched = await write(rec, r.value);
    if (matched) {
      summary.reencrypted += 1;
      logger.log(`[reencrypt-secrets] ${where}: ${r.keyId} -> ${ring.currentId}`);
    } else {
      summary.changedMeanwhile += 1;
      logger.log(`[reencrypt-secrets] ${where} changed while running; left alone (re-run to pick it up)`);
    }
  }
  return summary;
}
