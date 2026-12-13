// Staff 2FA over HTTP: the multi-mode first login (password → setup token → enrol → challenge) must end
// with a staff session, which the routes did not do: /2fa/setup and /2fa/confirm ignored the setup token
// (401 "Personel kimliği gerekli") and /2fa/challenge-verify returned no access token.
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.JWT_SECRET = 'player_sec_32_bytes_long_1234567!';
process.env.JWT_STAFF_SECRET = 'staff_sec_32_bytes_long_1234567!';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import speakeasy from 'speakeasy';

const { default: StaffAccount } = await import('../src/models/StaffAccount.js');
const { default: staffAuthRoutes } = await import('../src/routes/staffAuth.js');
const { default: staff2faRoutes } = await import('../src/routes/staff2fa.js');
const { errorHandler } = await import('../src/middleware/error.js');
const { verifyStaffAccess } = await import('../src/services/staffSession.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO_2FA || 'mongodb://127.0.0.1:27017/vip90_test_staff_2fa_http';

describe('Staff 2FA over HTTP (multi mode)', () => {
  let server; let base;
  const post = async (path, body, token) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body || {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})), cookie: res.headers.get('set-cookie') || '' };
  };

  before(async () => {
    await mongoose.connect(TEST_DB);
    await mongoose.connection.dropDatabase();
    await StaffAccount.create({ email: 'owner@platform.test', username: 'owner', password: 'Correct-Horse-1' });
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/staff/auth', staffAuthRoutes);
    app.use('/api/staff/auth/2fa', staff2faRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server?.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  let secret;

  it('rejects enrolment without a token and with a forged one', async () => {
    assert.equal((await post('/api/staff/auth/2fa/setup')).status, 401);
    assert.equal((await post('/api/staff/auth/2fa/setup', {}, 'not-a-jwt')).status, 401);
  });

  it('enrols with the setup token issued at first login', async () => {
    const login = await post('/api/staff/auth/login', { username: 'owner', password: 'Correct-Horse-1' });
    assert.equal(login.status, 200);
    assert.equal(login.body.requires2faSetup, true);

    const setup = await post('/api/staff/auth/2fa/setup', {}, login.body.setupToken);
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    assert.ok(setup.body.secret);
    secret = setup.body.secret;

    const confirm = await post('/api/staff/auth/2fa/confirm', { secret, token: speakeasy.totp({ secret, encoding: 'base32' }) }, login.body.setupToken);
    assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
    assert.equal(confirm.body.backupCodes.length, 8);

    // The setup token cannot re-enrol (replace) an enabled second factor.
    const again = await post('/api/staff/auth/2fa/confirm', { secret, token: speakeasy.totp({ secret, encoding: 'base32' }) }, login.body.setupToken);
    assert.ok(again.status === 400 || again.status === 401, `re-enrol refused, got ${again.status}`);
  });

  it('the challenge ends with an OTP-backed staff session and refresh cookie', async () => {
    const login = await post('/api/staff/auth/login', { username: 'owner', password: 'Correct-Horse-1' });
    assert.equal(login.body.requires2fa, true);
    const verified = await post('/api/staff/auth/2fa/challenge-verify', {
      challengeToken: login.body.challengeToken, code: speakeasy.totp({ secret, encoding: 'base32' }),
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.ok(verified.body.accessToken, 'access token issued');
    const payload = verifyStaffAccess(verified.body.accessToken);
    assert.deepEqual(payload.amr, ['pwd', 'otp']);
    assert.equal(payload.scp, 'platform');
    assert.match(verified.cookie, /staffRefreshToken=/);
  });

  it('a new session works at once although an older one was just used (auth-state cache)', async () => {
    const session = async () => {
      const login = await post('/api/staff/auth/login', { username: 'owner', password: 'Correct-Horse-1' });
      const v = await post('/api/staff/auth/2fa/challenge-verify', { challengeToken: login.body.challengeToken, code: speakeasy.totp({ secret, encoding: 'base32' }) });
      return v.body.accessToken;
    };
    const me = async (token) => (await fetch(`${base}/api/staff/auth/me`, { headers: { authorization: `Bearer ${token}` } })).status;
    const first = await session();
    assert.equal(await me(first), 200); // caches the auth state for this staff account
    const second = await session();
    assert.equal(await me(second), 200, 'the newer token is not rejected by the cached older version');
    assert.equal(await me(first), 401, 'the older token is retired');
  });

  it('a setup token is not a staff session', async () => {
    const owner = await StaffAccount.findOne({ username: 'owner' });
    await StaffAccount.updateOne({ _id: owner._id }, { $set: { 'twoFactor.enabled': false } });
    const login = await post('/api/staff/auth/login', { username: 'owner', password: 'Correct-Horse-1' });
    const me = await fetch(`${base}/api/staff/auth/me`, { headers: { authorization: `Bearer ${login.body.setupToken}` } });
    assert.equal(me.status, 401);
  });
});
