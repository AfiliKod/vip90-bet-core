import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SECRET_SOURCES,
  credentialsDir,
  readCredentialFile,
  locateSecret,
  resolveSecret,
  resolveSecretEnv,
  readSecretSync,
  describeSecretSources,
} from '../../src/config/secrets.js';

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vip90-secrets-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('config/secrets (sources and permissions)', () => {
  test('supports env and file sources only (no KMS in CORE)', () => {
    assert.deepEqual(SECRET_SOURCES, ['env', 'file']);
  });

  test('credentialsDir prefers SECRETS_DIR, falls back to systemd CREDENTIALS_DIRECTORY, refuses relative paths', () => {
    assert.equal(credentialsDir({}), null);
    assert.equal(credentialsDir({ CREDENTIALS_DIRECTORY: '/run/credentials/vip90.service' }), '/run/credentials/vip90.service');
    assert.equal(
      credentialsDir({ SECRETS_DIR: '/etc/vip90/secrets', CREDENTIALS_DIRECTORY: '/run/credentials/vip90.service' }),
      '/etc/vip90/secrets',
    );
    assert.throws(() => credentialsDir({ SECRETS_DIR: './relative-secrets' }), /absolute path/);
    assert.throws(() => credentialsDir({ CREDENTIALS_DIRECTORY: 'creds' }), /absolute path/);
  });

  test('accepts mode 0400, 0440 (systemd LoadCredential), 0600, and 0640; strips one trailing newline', async () => {
    await withTempDir((dir) => {
      for (const [name, mode, raw] of [
        ['SECRET_0400', 0o400, 'val-400\n'],
        ['SECRET_0440', 0o440, 'val-440\r\n'],
        ['SECRET_0600', 0o600, 'val-600'],
        ['SECRET_0640', 0o640, '  val-640  \n'],
      ]) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, raw, { mode });
        fs.chmodSync(file, mode);
        assert.equal(readCredentialFile(dir, name), `val-${mode.toString(8)}`);
      }
      // Missing file returns undefined
      assert.equal(readCredentialFile(dir, 'MISSING_SECRET'), undefined);
      // Empty file returns undefined
      const emptyFile = path.join(dir, 'EMPTY_SECRET');
      fs.writeFileSync(emptyFile, '\n', { mode: 0o440 });
      fs.chmodSync(emptyFile, 0o440);
      assert.equal(readCredentialFile(dir, 'EMPTY_SECRET'), undefined);
    });
  });

  test('refuses world-readable/world-accessible, group-writable, executable, and non-regular credential files', () => {
    for (const [mode, label] of [
      [0o100444, '0444'],
      [0o100644, '0644'],
      [0o100404, '0404'],
      [0o100666, '0666'],
      [0o100401, '0401'],
      [0o100660, '0660'],
      [0o100460, '0460'],
      [0o100450, '0450'],
      [0o100500, '0500'],
    ]) {
      const fakeFs = {
        statSync: () => ({ isFile: () => true, mode }),
        readFileSync: () => 'secret-value',
      };
      assert.throws(
        () => readCredentialFile('/run/credentials/app', 'JWT_SECRET', { fs: fakeFs }),
        new RegExp(`mode ${label}`),
        `expected mode ${label} to be rejected`,
      );
    }

    const dirFs = {
      statSync: () => ({ isFile: () => false, mode: 0o040400 }),
      readFileSync: () => '',
    };
    assert.throws(
      () => readCredentialFile('/run/credentials/app', 'JWT_SECRET', { fs: dirFs }),
      /not a regular file/,
    );
  });

  test('enforces one source per secret name: env + file conflict throws', async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, 'JWT_SECRET');
      fs.writeFileSync(file, 'file-jwt-secret\n', { mode: 0o440 });
      fs.chmodSync(file, 0o440);

      const env = { CREDENTIALS_DIRECTORY: dir, JWT_SECRET: 'env-jwt-secret' };
      assert.deepEqual(locateSecret('JWT_SECRET', env), ['env', 'file']);
      assert.throws(() => readSecretSync('JWT_SECRET', env), /more than one place \(env, file\)/);
      await assert.rejects(() => resolveSecret('JWT_SECRET', { env }), /more than one place/);

      const described = describeSecretSources(['JWT_SECRET', 'JWT_REFRESH_SECRET'], env);
      assert.deepEqual(described, { JWT_SECRET: 'conflict', JWT_REFRESH_SECRET: null });
    });
  });

  test('resolveSecretEnv returns a copy without mutating the input env', async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, 'JWT_SECRET');
      fs.writeFileSync(file, 'from-file-0440\n', { mode: 0o440 });
      fs.chmodSync(file, 0o440);

      const input = { CREDENTIALS_DIRECTORY: dir, JWT_REFRESH_SECRET: 'from-env' };
      const { env, sources } = await resolveSecretEnv(input, ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'JWT_STAFF_SECRET']);
      assert.equal(input.JWT_SECRET, undefined, 'input env must not be mutated');
      assert.equal(env.JWT_SECRET, 'from-file-0440');
      assert.equal(env.JWT_REFRESH_SECRET, 'from-env');
      assert.deepEqual(sources, { JWT_SECRET: 'file', JWT_REFRESH_SECRET: 'env' });
    });
  });
});
