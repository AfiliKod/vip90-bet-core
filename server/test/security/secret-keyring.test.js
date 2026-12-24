import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import {
  LEGACY_KEY_ID,
  VERSIONED_PREFIX,
  parseKeyring,
  payloadKeyId,
  encryptWithKeyring,
  decryptWithKeyring,
  needsReencryption,
  reencryptStored,
} from '../../src/utils/secretKeyring.js';
import { reencryptRecords } from '../../src/utils/secretReencrypt.js';
import {
  encryptSecret,
  decryptSecret,
  encryptSensitive,
  decryptSensitive,
  hasEncryptionKey,
} from '../../src/utils/secretCrypto.js';
import User from '../../src/models/User.js';
import StaffAccount from '../../src/models/StaffAccount.js';
import Setting from '../../src/models/Setting.js';
import { runReencryptSecrets } from '../../scripts/reencrypt-secrets.mjs';

const KEY_LEGACY = '1'.repeat(64);
const KEY_1 = '2'.repeat(64);
const KEY_2 = '3'.repeat(64);
const TEST_URI = process.env.TEST_MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vip90_test_secret_keyring';

function dbUri(base, name) {
  const m = base.match(/^(mongodb(?:\+srv)?:\/\/[^/]+\/)([^?]*)(\?.*)?$/);
  if (!m) return base;
  return `${m[1]}${name}${m[3] || ''}`;
}

describe('secretKeyring (pure)', () => {
  test('legacy mode without currentKeyId produces unversioned payloads; versioned mode writes k:<id>:…', () => {
    const legacyOnly = parseKeyring({ legacyKey: KEY_LEGACY });
    const oldCt = encryptWithKeyring('totp-secret-1', legacyOnly);
    assert.equal(oldCt.startsWith(VERSIONED_PREFIX), false);
    assert.equal(payloadKeyId(oldCt), LEGACY_KEY_ID);
    assert.equal(decryptWithKeyring(oldCt, legacyOnly), 'totp-secret-1');

    // Rotate to k1 while keeping legacy for reads
    const rotated = parseKeyring({ legacyKey: KEY_LEGACY, keyring: `k1:${KEY_1}`, currentKeyId: 'k1' });
    assert.equal(decryptWithKeyring(oldCt, rotated), 'totp-secret-1');
    assert.equal(needsReencryption(oldCt, rotated), true);

    const newCt = encryptWithKeyring('totp-secret-2', rotated);
    assert.ok(newCt.startsWith('k:k1:'));
    assert.equal(payloadKeyId(newCt), 'k1');
    assert.equal(decryptWithKeyring(newCt, rotated), 'totp-secret-2');
    assert.equal(needsReencryption(newCt, rotated), false);

    // Rotate again to k2: reads legacy, k1, and k2
    const rotated2 = parseKeyring({ legacyKey: KEY_LEGACY, keyring: `k1:${KEY_1},k2:${KEY_2}`, currentKeyId: 'k2' });
    assert.equal(decryptWithKeyring(oldCt, rotated2), 'totp-secret-1');
    assert.equal(decryptWithKeyring(newCt, rotated2), 'totp-secret-2');

    // After removing legacy, k1 and k2 values still decrypt; legacy fails clearly
    const noLegacy = parseKeyring({ keyring: `k1:${KEY_1},k2:${KEY_2}`, currentKeyId: 'k2' });
    assert.equal(decryptWithKeyring(newCt, noLegacy), 'totp-secret-2');
    assert.throws(() => decryptWithKeyring(oldCt, noLegacy), /OPERATOR_SECRET_ENCRYPTION_KEY/);
  });

  test('parseKeyring rejects bad ids, reserved legacy id, duplicates, shared key bytes, and unknown current id', () => {
    assert.throws(() => parseKeyring({ legacyKey: 'short' }), /32 bytes/);
    assert.throws(() => parseKeyring({ keyring: `legacy:${KEY_1}` }), /not "legacy"/);
    assert.throws(() => parseKeyring({ keyring: `bad id:${KEY_1}` }), /every entry is id:hex64/);
    assert.throws(() => parseKeyring({ keyring: `k1:${KEY_1},k1:${KEY_2}` }), /lists key id k1 twice/);
    assert.throws(() => parseKeyring({ legacyKey: KEY_1, keyring: `k1:${KEY_1}` }), /share the same key/);
    assert.throws(() => parseKeyring({ keyring: `k1:${KEY_1}`, currentKeyId: 'missing' }), /is not in OPERATOR_SECRET_KEYRING/);
  });

  test('reencryptStored & reencryptRecords handle wrapped/bare payloads, dry-run, conditional writes, and undecryptable values', async () => {
    const rLegacy = parseKeyring({ legacyKey: KEY_LEGACY });
    const rK1 = parseKeyring({ legacyKey: KEY_LEGACY, keyring: `k1:${KEY_1}`, currentKeyId: 'k1' });
    const rUnknown = parseKeyring({ keyring: `k9:${KEY_2}`, currentKeyId: 'k9' });

    const bare = encryptWithKeyring('smtp-pass', rLegacy);
    const wrapped = 'enc:v1:' + encryptWithKeyring('2fa-secret', rLegacy);
    const alreadyCurrent = 'enc:v1:' + encryptWithKeyring('fresh', rK1);
    const unknownKey = 'enc:v1:' + encryptWithKeyring('orphan', rUnknown);

    assert.equal(reencryptStored('plain-setting', rK1).status, 'not-encrypted');
    assert.equal(reencryptStored(alreadyCurrent, rK1).status, 'current');
    assert.equal(reencryptStored(unknownKey, rK1).status, 'undecryptable');

    const records = [
      { collection: 'settings', id: 'smtp.pass', field: 'value', value: bare },
      { collection: 'users', id: 'u1', field: 'twoFactorSecret', value: wrapped },
      { collection: 'users', id: 'u2', field: 'twoFactorSecret', value: alreadyCurrent },
      { collection: 'users', id: 'u3', field: 'twoFactorSecret', value: unknownKey },
      { collection: 'settings', id: 'site.name', field: 'value', value: 'My Brand' },
    ];

    const dry = await reencryptRecords(records, rK1, { dryRun: true, logger: { log: () => {} } });
    assert.equal(dry.scanned, 5);
    assert.equal(dry.encrypted, 4);
    assert.equal(dry.current, 1);
    assert.equal(dry.wouldReencrypt, 2);
    assert.equal(dry.undecryptable, 1);

    const written = [];
    const commit = await reencryptRecords(records, rK1, {
      dryRun: false,
      logger: { log: () => {} },
      write: async (rec, newValue) => {
        if (rec.id === 'smtp.pass') return false; // simulate concurrent change
        written.push({ rec, newValue });
        return true;
      },
    });
    assert.equal(commit.reencrypted, 1);
    assert.equal(commit.changedMeanwhile, 1);
    assert.equal(written.length, 1);
    assert.ok(written[0].newValue.startsWith('enc:v1:k:k1:'));
    assert.equal(decryptWithKeyring(written[0].newValue.slice('enc:v1:'.length), rK1), '2fa-secret');
  });

  test('secretCrypto reads keyring from env or 0440 credential file and reports hasEncryptionKey()', () => {
    const saved = {};
    for (const k of ['OPERATOR_SECRET_ENCRYPTION_KEY', 'OPERATOR_SECRET_KEYRING', 'OPERATOR_SECRET_CURRENT_KEY_ID', 'SECRETS_DIR', 'CREDENTIALS_DIRECTORY']) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vip90-crypto-ring-'));
    try {
      assert.equal(hasEncryptionKey(), false);

      // Put legacy key and keyring in 0440 credential files
      fs.writeFileSync(path.join(dir, 'OPERATOR_SECRET_ENCRYPTION_KEY'), `${KEY_LEGACY}\n`, { mode: 0o440 });
      fs.chmodSync(path.join(dir, 'OPERATOR_SECRET_ENCRYPTION_KEY'), 0o440);
      fs.writeFileSync(path.join(dir, 'OPERATOR_SECRET_KEYRING'), `k1:${KEY_1}\n`, { mode: 0o440 });
      fs.chmodSync(path.join(dir, 'OPERATOR_SECRET_KEYRING'), 0o440);
      process.env.CREDENTIALS_DIRECTORY = dir;

      assert.equal(hasEncryptionKey(), true);
      const legacyCt = encryptSensitive('secret-from-legacy');
      assert.equal(legacyCt.startsWith('enc:v1:k:'), false);
      assert.equal(decryptSensitive(legacyCt), 'secret-from-legacy');

      // Opt into k1
      process.env.OPERATOR_SECRET_CURRENT_KEY_ID = 'k1';
      const k1Ct = encryptSensitive('secret-from-k1');
      assert.ok(k1Ct.startsWith('enc:v1:k:k1:'));
      assert.equal(decryptSensitive(k1Ct), 'secret-from-k1');
      assert.equal(decryptSensitive(legacyCt), 'secret-from-legacy');
      assert.equal(decryptSecret(encryptSecret('bare-secret')), 'bare-secret');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('reencrypt-secrets script (MongoDB: users, staffaccounts, settings)', () => {
  before(async () => {
    await mongoose.connect(dbUri(TEST_URI, 'vip90_test_secret_keyring'));
    await mongoose.connection.dropDatabase();
  });

  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      User.collection.deleteMany({}),
      StaffAccount.collection.deleteMany({}),
      Setting.collection.deleteMany({}),
    ]);
  });

  test('re-encrypts User 2FA, StaffAccount 2FA, and encrypted Setting rows from legacy to k1', async () => {
    const legacyRing = parseKeyring({ legacyKey: KEY_LEGACY });
    const encSens = (plain) => 'enc:v1:' + encryptWithKeyring(plain, legacyRing);
    const encBare = (plain) => encryptWithKeyring(plain, legacyRing);

    const userId = new mongoose.Types.ObjectId();
    const staffId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({
      _id: userId,
      username: 'reenc_user',
      email: 'reenc_user@example.com',
      password: 'x',
      twoFactorSecret: encSens('USER-TOTP-BASE32'),
      twoFactorBackupCodes: encSens(JSON.stringify(['CODE1', 'CODE2'])),
    });
    await StaffAccount.collection.insertOne({
      _id: staffId,
      email: 'reenc_staff@example.com',
      username: 'reenc_staff',
      password: 'x',
      twoFactor: { enabled: true, secretEnc: encSens('STAFF-TOTP-BASE32'), backupCodesHash: [] },
    });
    await Setting.collection.insertMany([
      { key: 'smtp.pass', value: encBare('smtp-secret-value') },
      { key: 'sms.twilio.authToken', value: encSens('twilio-token-value') },
      { key: 'site.name', value: 'Plain Brand Name' },
    ]);

    const env = {
      OPERATOR_SECRET_ENCRYPTION_KEY: KEY_LEGACY,
      OPERATOR_SECRET_KEYRING: `k1:${KEY_1}`,
      OPERATOR_SECRET_CURRENT_KEY_ID: 'k1',
    };

    const dry = await runReencryptSecrets({ dryRun: true, env, logger: { log: () => {} } });
    assert.equal(dry.wouldReencrypt, 5);
    assert.equal(dry.reencrypted, 0);

    const commit = await runReencryptSecrets({ dryRun: false, env, logger: { log: () => {} } });
    assert.equal(commit.reencrypted, 5);
    assert.equal(commit.undecryptable, 0);

    // Now decrypt every rewritten record using ONLY k1 (legacy removed!)
    const k1Only = parseKeyring({ keyring: `k1:${KEY_1}`, currentKeyId: 'k1' });
    const u = await User.collection.findOne({ _id: userId });
    assert.ok(u.twoFactorSecret.startsWith('enc:v1:k:k1:'));
    assert.equal(decryptWithKeyring(u.twoFactorSecret.slice('enc:v1:'.length), k1Only), 'USER-TOTP-BASE32');
    assert.equal(decryptWithKeyring(u.twoFactorBackupCodes.slice('enc:v1:'.length), k1Only), JSON.stringify(['CODE1', 'CODE2']));

    const st = await StaffAccount.collection.findOne({ _id: staffId });
    assert.ok(st.twoFactor.secretEnc.startsWith('enc:v1:k:k1:'));
    assert.equal(decryptWithKeyring(st.twoFactor.secretEnc.slice('enc:v1:'.length), k1Only), 'STAFF-TOTP-BASE32');

    const smtp = await Setting.collection.findOne({ key: 'smtp.pass' });
    assert.ok(smtp.value.startsWith('k:k1:'));
    assert.equal(decryptWithKeyring(smtp.value, k1Only), 'smtp-secret-value');

    const tw = await Setting.collection.findOne({ key: 'sms.twilio.authToken' });
    assert.ok(tw.value.startsWith('enc:v1:k:k1:'));
    assert.equal(decryptWithKeyring(tw.value.slice('enc:v1:'.length), k1Only), 'twilio-token-value');

    const plain = await Setting.collection.findOne({ key: 'site.name' });
    assert.equal(plain.value, 'Plain Brand Name');

    // Second run is idempotent
    const rerun = await runReencryptSecrets({ dryRun: false, env, logger: { log: () => {} } });
    assert.equal(rerun.reencrypted, 0);
    assert.equal(rerun.current, 5);
  });
});
