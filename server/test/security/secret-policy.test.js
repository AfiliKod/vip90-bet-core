import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BREAK_GLASS_VAR,
  MANAGED_SECRET_NAMES,
  WALLET_SECRET_NAMES,
  checkManagedSecrets,
  checkWalletKeyPolicy,
  secretPosture,
} from '../../src/config/secretPolicy.js';
import { bootSecrets } from '../../src/config/secretBoot.js';
import { validateTenancyStartup } from '../../src/config/tenancy.js';

const SERVER_JS = fileURLToPath(new URL('../../src/server.js', import.meta.url));
const PROD = { NODE_ENV: 'production' };
const TEST_MNEMONIC = 'test test test test test test test test test test test junk';
const TEST_PK = '1'.repeat(64);
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

function quietLogger() {
  const lines = { warn: [], error: [], info: [] };
  return {
    lines,
    warn: (m) => lines.warn.push(String(m)),
    error: (m) => lines.error.push(String(m)),
    info: (m) => lines.info.push(String(m)),
  };
}

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vip90-policy-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('CORE secret policy & boot guard', () => {
  test('NC chain signing keys are NOT in CORE managed secrets', () => {
    for (const ncVar of ['NC_SERVER_SIGNER_KEY', 'NC_COMPLIANCE_SIGNER_KEY', 'NC_RELAYER_KEY', 'NC_REWARDER_KEY']) {
      assert.equal(MANAGED_SECRET_NAMES.includes(ncVar), false);
    }
    assert.deepEqual(WALLET_SECRET_NAMES, ['CRYPTO_SEED_PHRASE', 'HOT_WALLET_PRIVATE_KEY']);
  });

  test('production refuses plaintext CORE wallet secrets in env without break-glass, never leaks values', async () => {
    const err = await bootSecrets({ ...PROD, CRYPTO_SEED_PHRASE: TEST_MNEMONIC }, { logger: quietLogger() }).catch((e) => e);
    assert.ok(err instanceof Error);
    assert.match(err.message, /refusing to start.*CRYPTO_SEED_PHRASE/);
    assert.equal(err.message.includes('junk'), false);

    assert.throws(
      () => checkWalletKeyPolicy({ env: { ...PROD, HOT_WALLET_PRIVATE_KEY: TEST_PK } }),
      /refusing to start.*HOT_WALLET_PRIVATE_KEY/,
    );
  });

  test('production allows break-glass with loud banner, warns on other env secrets, dev stays silent', async () => {
    const log = quietLogger();
    const r = await bootSecrets(
      { ...PROD, HOT_WALLET_PRIVATE_KEY: TEST_PK, [BREAK_GLASS_VAR]: '1', JWT_SECRET: 'test-jwt-secret' },
      { logger: log },
    );
    assert.equal(r.breakGlass, true);
    assert.deepEqual(r.plaintextKeys, ['HOT_WALLET_PRIVATE_KEY']);
    assert.equal(log.lines.error.length, 1);
    assert.match(log.lines.error[0], /BREAK-GLASS/);
    assert.equal(log.lines.error[0].includes(TEST_PK), false);
    assert.ok(log.lines.warn.some((w) => /plaintext in the environment: JWT_SECRET/.test(w)));

    const dev = quietLogger();
    const d = await bootSecrets({ NODE_ENV: 'development', CRYPTO_SEED_PHRASE: TEST_MNEMONIC, JWT_SECRET: 'x' }, { logger: dev });
    assert.equal(d.breakGlass, false);
    assert.deepEqual(dev.lines, { warn: [], error: [], info: [] });
  });

  test('wallet and operator secrets in 0440/0400 credential files pass production boot with no warnings', async () => {
    await withTempDir(async (dir) => {
      const write = (name, val, mode) => {
        const p = path.join(dir, name);
        fs.writeFileSync(p, `${val}\n`, { mode });
        fs.chmodSync(p, mode);
      };
      write('CRYPTO_SEED_PHRASE', TEST_MNEMONIC, 0o440);
      write('OPERATOR_SECRET_ENCRYPTION_KEY', KEY_A, 0o400);
      write('JWT_SECRET', 'jwt-from-0440-file', 0o440);
      write('JWT_STAFF_SECRET', 'staff-from-0440-file', 0o440);

      const env = { ...PROD, CREDENTIALS_DIRECTORY: dir };
      const log = quietLogger();
      const boot = await bootSecrets(env, { logger: log });
      assert.equal(boot.breakGlass, false);
      assert.deepEqual(boot.warnings, []);
      assert.deepEqual(log.lines, { warn: [], error: [], info: [] });

      const posture = secretPosture(env);
      assert.equal(posture.production, true);
      assert.deepEqual(posture.breakGlass, { enabled: false, keys: [] });
      assert.equal(posture.sources.CRYPTO_SEED_PHRASE, 'file');
      assert.equal(posture.sources.OPERATOR_SECRET_ENCRYPTION_KEY, 'file');
      assert.equal(posture.sources.JWT_SECRET, 'file');
      assert.deepEqual(posture.warnings, []);
      const json = JSON.stringify(posture);
      assert.equal(json.includes(TEST_MNEMONIC), false);
      assert.equal(json.includes(KEY_A), false);

      // Multi-mode startup validation accepts JWT_STAFF_SECRET and OPERATOR_SECRET_ENCRYPTION_KEY from credential files
      const tenancyProblems = validateTenancyStartup({
        TENANCY_MODE: 'multi',
        PLATFORM_HOST: 'platform.example.test',
        CREDENTIALS_DIRECTORY: dir,
      });
      assert.deepEqual(tenancyProblems, []);
    });
  });

  test('multi-source conflict or world-readable credential file stops boot', async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, 'JWT_SECRET');
      fs.writeFileSync(file, 'file-secret\n', { mode: 0o440 });
      fs.chmodSync(file, 0o440);

      assert.throws(
        () => checkManagedSecrets({ SECRETS_DIR: dir, JWT_SECRET: 'env-secret' }),
        /more than one place.*JWT_SECRET/,
      );
      await assert.rejects(
        () => bootSecrets({ NODE_ENV: 'development', SECRETS_DIR: dir, JWT_SECRET: 'env-secret' }, { logger: quietLogger() }),
        /more than one place.*JWT_SECRET/,
      );

      const looseFs = {
        statSync: () => ({ isFile: () => true, mode: 0o100644 }),
        readFileSync: () => 'x',
      };
      await assert.rejects(
        () => bootSecrets({ NODE_ENV: 'development', SECRETS_DIR: '/creds' }, { logger: quietLogger(), deps: { fs: looseFs } }),
        /mode 0644/,
      );
    });
  });

  test('boot validates OPERATOR_SECRET_* keyring', async () => {
    await assert.rejects(
      () => bootSecrets({ OPERATOR_SECRET_ENCRYPTION_KEY: 'too-short' }, { logger: quietLogger() }),
      /32 bytes/,
    );
    await assert.rejects(
      () => bootSecrets({ OPERATOR_SECRET_KEYRING: `k1:${KEY_A}`, OPERATOR_SECRET_CURRENT_KEY_ID: 'k2' }, { logger: quietLogger() }),
      /OPERATOR_SECRET_CURRENT_KEY_ID k2 is not in OPERATOR_SECRET_KEYRING/,
    );
    const log = quietLogger();
    const res = await bootSecrets(
      { OPERATOR_SECRET_ENCRYPTION_KEY: KEY_A, OPERATOR_SECRET_KEYRING: `k1:${KEY_B}`, OPERATOR_SECRET_CURRENT_KEY_ID: 'k1' },
      { logger: log },
    );
    assert.equal(res.currentKeyId, 'k1');
    assert.match(log.lines.info[0], /new values use key id k1/);
  });

  test('server.js exits 1 at boot on multi-source conflict or production plaintext wallet secret', async () => {
    const runBoot = (env) => new Promise((resolve, reject) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vip90-server-boot-'));
      const child = spawn(process.execPath, [SERVER_JS], {
        cwd,
        env: { PATH: process.env.PATH, MONGODB_URI: 'mongodb://127.0.0.1:1/none', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (c) => { stderr += c; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('server.js boot did not exit')); }, 30_000);
      child.on('close', (code) => {
        clearTimeout(timer);
        fs.rmSync(cwd, { recursive: true, force: true });
        resolve({ code, stderr });
      });
    });

    const prodRes = await runBoot({ NODE_ENV: 'production', HOT_WALLET_PRIVATE_KEY: TEST_PK });
    assert.equal(prodRes.code, 1);
    assert.match(prodRes.stderr, /\[secrets\].*refusing to start.*HOT_WALLET_PRIVATE_KEY/);
    assert.equal(prodRes.stderr.includes(TEST_PK), false);

    await withTempDir(async (dir) => {
      const f = path.join(dir, 'OPERATOR_SECRET_ENCRYPTION_KEY');
      fs.writeFileSync(f, `${KEY_A}\n`, { mode: 0o440 });
      fs.chmodSync(f, 0o440);
      const conflictRes = await runBoot({
        NODE_ENV: 'test',
        SECRETS_DIR: dir,
        OPERATOR_SECRET_ENCRYPTION_KEY: KEY_B,
      });
      assert.equal(conflictRes.code, 1);
      assert.match(conflictRes.stderr, /\[secrets\].*more than one place.*OPERATOR_SECRET_ENCRYPTION_KEY/);
    });
  });
});
