import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeEnvironment, checkPassword, demoEmail } from '../scripts/lib/demoSeedGuards.mjs';

const OK = { HOMOLOGATION_MODE: 'true', TENANCY_MODE: 'single', NODE_ENV: 'development', MONGODB_URI: 'mongodb://127.0.0.1:27017/demo' };

describe('demo seed guards', () => {
  it('accepts a local homologation setup', () => {
    assert.deepEqual(assertSafeEnvironment(OK, []), []);
    assert.deepEqual(assertSafeEnvironment({ ...OK, MONGODB_URI: 'mongodb://user:pw@localhost:27250/x?replicaSet=r' }, []), []);
  });
  it('refuses without HOMOLOGATION_MODE, in production, in multi-tenant mode', () => {
    assert.equal(assertSafeEnvironment({ ...OK, HOMOLOGATION_MODE: 'false' }, []).length, 1);
    assert.equal(assertSafeEnvironment({ ...OK, NODE_ENV: 'production' }, []).length, 1);
    assert.equal(assertSafeEnvironment({ ...OK, TENANCY_MODE: 'multi' }, []).length, 1);
  });
  it('refuses remote databases unless explicitly allowed', () => {
    const remote = { ...OK, MONGODB_URI: 'mongodb+srv://u:p@cluster.example.test/db' };
    assert.equal(assertSafeEnvironment(remote, []).length, 1);
    assert.deepEqual(assertSafeEnvironment(remote, ['--allow-non-loopback']), []);
    assert.equal(assertSafeEnvironment({ ...OK, MONGODB_URI: '' }, []).length, 1);
  });
  it('password rule mirrors registration', () => {
    assert.equal(checkPassword('Short1'), false);
    assert.equal(checkPassword('nouppercase1'), false);
    assert.equal(checkPassword('NoDigitHere'), false);
    assert.equal(checkPassword('Valid12345'), true);
    assert.equal(checkPassword(undefined), false);
  });
  it('demo accounts use the reserved .local domain', () => {
    assert.equal(demoEmail('Demo_Player'), 'demo_player@demo.local');
  });
});
