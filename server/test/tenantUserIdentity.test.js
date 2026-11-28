import { test, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { ethers } from 'ethers';

process.env.TENANCY_MODE = 'multi';
process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
process.env.JWT_SECRET = 't21-test-player-secret';
process.env.JWT_REFRESH_SECRET = 't21-test-refresh-secret';
const mails = [];
mock.module('../src/services/systemMail.js', { namedExports: {
  sendActionMail: async (event, data) => { mails.push({ event, data }); return { mock: true }; },
} });
mock.module('../src/services/smsTemplate.js', { namedExports: { dispatchSmsEvent: async () => {} } });
const { default: User } = await import('../src/models/User.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { runWithTenant } = await import('../src/tenancy/context.js');
const { hashToken } = await import('../src/utils/tokenHash.js');
const auth = await import('../src/controllers/auth.js');
const { updateEmail } = await import('../src/controllers/users.js');
const { createUser } = await import('../src/controllers/admin.js');
const social = await import('../src/services/socialAuth.js');
const web3 = await import('../src/services/web3Auth.js');
const { resolveUniquePhone } = await import('../src/services/userPhone.js');
const { createProviderUser } = await import('../src/services/providerUsername.js');
const { default: migration } = await import('../migrations/0010_tenancy_user_unique_per_tenant.js');
const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const password = 'TestPassword123';
const email = 'shared@identity.example.com';

async function call(tenantId, handler, validated, extra = {}) {
  const result = { status: 200 };
  const req = { validated, tenant: { id: tenantId }, headers: {}, ip: '127.0.0.1', ...extra };
  const res = {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; }, cookie() {},
  };
  await runWithTenant(tenantId, () => handler(req, res, e => { result.error = e; }));
  return result;
}
function success(result) {
  assert.equal(result.error, undefined, result.error?.stack);
  return result.body;
}
const register = tenant => call(tenant, auth.register, { username: 'shared_player', email, password, acceptedTerms: true, acceptedKvkk: true });
const find = (tenant, filter = {}) => runWithTenant(tenant, () => User.findOne(filter).select('+passwordResetToken +emailVerificationToken'));

before(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017/core_test_t21_identity');
  await migration.up();
  await Domain.create([
    { tenantId: T1, host: 'one.identity.example.com', isPrimary: true, verifiedAt: new Date() },
    { tenantId: T2, host: 'two.identity.example.com', isPrimary: true, verifiedAt: new Date() },
  ]);
});
beforeEach(async () => {
  await User.collection.deleteMany({});
  mails.length = 0;
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('M1: registration and username login resolve shared identities independently; own-tenant duplicates retain USER_EXISTS', async () => {
  const one = success(await register(T1));
  const two = success(await register(T2));
  assert.notEqual(String(one.user._id), String(two.user._id));
  for (const [tenant, user] of [[T1, one.user], [T2, two.user]]) {
    assert.equal(String(user.tenantId), String(tenant));
    const login = success(await call(tenant, auth.login, { username: 'shared_player', password }));
    assert.equal(String(login.user._id), String(user._id));
    assert.equal(jwt.decode(login.accessToken).tid, String(tenant));
  }
  const duplicate = await register(T1);
  assert.equal(duplicate.error?.code, 'USER_EXISTS');
  assert.equal(duplicate.error?.status, 409);
});

test('M1: the same wallet can register and log in at both tenants; linking inside a tenant still fails', async () => {
  const wallet = ethers.Wallet.createRandom();
  const address = wallet.address.toLowerCase();
  const users = [];
  for (const tenant of [T1, T2, T1, T2]) {
    const result = await runWithTenant(tenant, async () => {
      const nonce = web3.setAuthNonce(address);
      const message = web3.generateAuthMessage(nonce, 'Identity test');
      return web3.authenticateWithWallet({ address, message, signature: await wallet.signMessage(message) });
    });
    assert.equal(String(result.user.tenantId), String(tenant));
    assert.equal(jwt.decode(result.accessToken).tid, String(tenant));
    assert.equal(result.isNewUser, users.length < 2);
    users.push(String(result.user._id));
    assert.equal(String((await runWithTenant(tenant, () => web3.getUserByWallet(address)))._id), users.at(-1));
    assert.equal(await runWithTenant(tenant, () => web3.isWalletLinked(address)), true);
  }
  assert.notEqual(users[0], users[1]);
  assert.deepEqual(users.slice(2), users.slice(0, 2));
  await assert.rejects(runWithTenant(T1, () => web3.linkWalletToUser({ userId: new mongoose.Types.ObjectId(), address })), e => e.code === 'WALLET_ALREADY_LINKED');
});

test('all seven identity compounds allow cross-tenant reuse and reject each same-tenant identity', async () => {
  const identities = { username: 'shared_player', email, walletAddress: 'synthetic-wallet', phone: 'synthetic-phone', googleId: 'synthetic-google', telegramId: 'synthetic-telegram', palaceUserCode: 'synthetic-palace' };
  for (const tenant of [T1, T2]) await runWithTenant(tenant, () => User.create({ ...identities, password }));
  for (const field of Object.keys(identities)) {
    await assert.rejects(runWithTenant(T1, () => User.create({ username: `unique_${field}`, email: `${field}@identity.example.com`, password, [field]: identities[field] })), e => e.code === 11000 && e.keyPattern.tenantId === 1 && e.keyPattern[field] === 1);
  }
});

test('M2: forgot/reset password only reads and changes the requesting tenant, including token lookup', async () => {
  success(await register(T1));
  success(await register(T2));
  const reset = success(await call(T1, auth.forgotPassword, { email }));
  const token = new URL(reset.devResetUrl).searchParams.get('token');
  const one = await find(T1);
  assert.equal(one.passwordResetToken, hashToken(token));
  assert.equal((await find(T2)).passwordResetToken, null);
  assert.equal(mails.find(m => m.event === 'user.passwordReset').data.user._id.toString(), one._id.toString());
  assert.equal((await call(T2, auth.resetPassword, { token, newPassword: 'ChangedPassword456' })).error?.code, 'INVALID_TOKEN');
  success(await call(T1, auth.resetPassword, { token, newPassword: 'ChangedPassword456' }));
  success(await call(T1, auth.login, { username: 'shared_player', password: 'ChangedPassword456' }));
  success(await call(T2, auth.login, { username: 'shared_player', password }));
});

test('email verification resend and token consumption stay within the requesting tenant', async () => {
  success(await register(T1));
  success(await register(T2));
  for (const tenant of [T1, T2]) await runWithTenant(tenant, () => User.updateOne({}, { emailVerified: false }));
  const resend = success(await call(T1, auth.resendVerification, { email }));
  const token = new URL(resend.devVerifyUrl).searchParams.get('token');
  assert.equal((await find(T2)).emailVerificationToken, null);
  assert.equal((await call(T2, auth.verifyEmail, { token })).error?.code, 'INVALID_TOKEN');
  success(await call(T1, auth.verifyEmail, { token }));
  assert.equal((await find(T1)).emailVerified, true);
  assert.equal((await find(T2)).emailVerified, false);
});

test('M2: Google email auto-link and linked-id lookup choose only the current tenant', async () => {
  success(await register(T1));
  success(await register(T2));
  const profile = { sub: 'shared-google-id', email, verified_email: true };
  const one = await runWithTenant(T1, () => social.findOrCreateGoogleUser(profile));
  assert.equal((await find(T2)).googleId, undefined);
  const two = await runWithTenant(T2, () => social.findOrCreateGoogleUser(profile));
  assert.notEqual(String(one._id), String(two._id));
  for (const [tenant, user] of [[T1, one], [T2, two]]) {
    const linked = await runWithTenant(tenant, () => social.findOrCreateGoogleUser({ ...profile, email: 'changed@identity.example.com' }));
    assert.equal(String(linked._id), String(user._id));
  }
});

test('M2: new Google and Telegram accounts share provider identities across tenants and reuse only their own account', async () => {
  for (const [fn, profile] of [
    [social.findOrCreateGoogleUser, { sub: 'new-shared-google', email, verified_email: true }],
    [social.findOrCreateTelegramUser, { id: 'synthetic-telegram-id', username: 'shared_telegram' }],
  ]) {
    const one = await runWithTenant(T1, () => fn(profile));
    const two = await runWithTenant(T2, () => fn(profile));
    assert.notEqual(String(one._id), String(two._id));
    assert.equal(one.username, two.username);
    assert.equal(one.email, two.email);
    for (const [tenant, user] of [[T1, one], [T2, two]]) {
      assert.equal(String((await runWithTenant(tenant, () => fn(profile)))._id), String(user._id));
    }
  }
});

test('admin creation and phone uniqueness use the request/ambient tenant', async () => {
  // NANP 555-01xx is reserved for fictional use.
  const phone = '+12025550123';
  for (const tenant of [T1, T2]) {
    success(await call(tenant, createUser, { username: 'admin_created', email, password, role: 'user', phone }, { user: { id: new mongoose.Types.ObjectId() } }));
  }
  assert.equal((await call(T1, createUser, { username: 'admin_created', email, password, role: 'user' })).error?.code, 'USER_EXISTS');
  await assert.rejects(runWithTenant(T1, () => resolveUniquePhone(phone)), e => e.code === 'PHONE_EXISTS');
  assert.equal(await runWithTenant(T2, async () => resolveUniquePhone(phone, { excludeUserId: (await find(T2))._id })), phone);
});

test('registration and admin creation map real compound duplicate races to USER_EXISTS', async () => {
  success(await register(T1));
  for (const handler of [auth.register, createUser]) {
    const lookup = mock.method(User, 'findOne', async () => null);
    try {
      const result = await call(T1, handler, { username: 'shared_player', email, password, role: 'user' });
      assert.equal(result.error?.code, 'USER_EXISTS');
      assert.equal(result.error?.status, 409);
    } finally { lookup.mock.restore(); }
  }
});

test('email changes permit another tenant email and retain EMAIL_TAKEN on a compound duplicate race', async () => {
  success(await register(T2));
  const one = await runWithTenant(T1, () => User.create({ username: 'one', email: 'first@identity.example.com', password }));
  success(await call(T1, updateEmail, { password, newEmail: email }, { user: { id: one._id } }));
  const other = await runWithTenant(T1, () => User.create({ username: 'other', email: 'other@identity.example.com', password }));
  // Preserve findById's query/select chain; only skip the duplicate precheck.
  const original = User.findOne;
  const lookup = mock.method(User, 'findOne', function(filter, ...args) {
    return filter.email ? Promise.resolve(null) : original.call(this, filter, ...args);
  });
  try {
    const result = await call(T1, updateEmail, { password, newEmail: email }, { user: { id: other._id } });
    assert.equal(result.error?.code, 'EMAIL_TAKEN');
    assert.equal(result.error?.status, 400);
  } finally { lookup.mock.restore(); }
});

test('provider concurrent-winner lookup remains tenant-scoped for compound email collisions', async () => {
  const one = await runWithTenant(T1, () => User.create({ username: 'one', email, password, googleId: 'shared-google' }));
  await runWithTenant(T2, () => User.create({ username: 'two', email, password, googleId: 'shared-google' }));
  const result = await runWithTenant(T1, () => createProviderUser(['new_candidate'], username => ({ username, email, password }), {
    findWinner: () => User.findOne({ googleId: 'shared-google' }),
  }));
  assert.equal(String(result.user._id), String(one._id));
  assert.equal(result.created, false);
});

test('identity queries without a tenant fail closed in multi mode', async () => {
  await assert.rejects(User.findOne({ email }), e => e.code === 'TENANT_SCOPE');
});
