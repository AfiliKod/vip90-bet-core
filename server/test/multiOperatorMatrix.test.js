// Custodial multi-operator regression matrix, rows M1, M2 and M5 (T10.2).
//
// TENANCY_MODE=multi, TENANCY_ENFORCEMENT=enforce, two custodial tenants on two
// hosts, the REAL app (server/src/app.js) served on 127.0.0.1 and driven over
// HTTP with the tenant Host header. Only the outbound edges are stubbed: system
// mail/SMS (to read the reset link) and Google's token/userinfo endpoints.
//
// M3 (isolation suite) and M4 (in-house adapter) are covered by existing suites;
// see the T10.2 coverage table in the change description.
//
// The env is set before the src modules are imported: app.js and several models
// read NODE_ENV / TENANCY_MODE at module load.
const savedEnv = {};
for (const key of ['NODE_ENV', 'TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'ADMIN_ALLOWED_IPS', 'CLIENT_URL',
  'EMAIL_VERIFICATION_REQUIRED', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI']) {
  savedEnv[key] = process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
// The platform's own origin: a tenant's OAuth and mail links must never use it.
process.env.CLIENT_URL = 'https://platform.matrix.example.com';
process.env.JWT_SECRET ||= 'mo-matrix-player-secret';
process.env.JWT_REFRESH_SECRET ||= 'mo-matrix-refresh-secret';
process.env.JWT_STAFF_SECRET ||= 'mo-matrix-staff-secret';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'b'.repeat(64);
for (const key of ['ADMIN_ALLOWED_IPS', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI']) {
  delete process.env[key];
}

import http from 'node:http';
import test, { before, after, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { ethers } from 'ethers';

// Only the mail send is replaced; every other export of the module stays real.
const mails = [];
const realSystemMail = await import('../src/services/systemMail.js');
mock.module('../src/services/systemMail.js', { namedExports: {
  ...realSystemMail,
  sendActionMail: async (event, data) => { mails.push({ event, data }); return { mock: true }; },
} });

const { default: User } = await import('../src/models/User.js');
const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { default: Transaction } = await import('../src/models/Transaction.js');
const { default: CasinoRound } = await import('../src/models/CasinoRound.js');
const { default: Bet } = await import('../src/models/Bet.js');
const { default: TenantDailyStat } = await import('../src/models/TenantDailyStat.js');
const { default: StaffAccount } = await import('../src/models/StaffAccount.js');
const { default: Role } = await import('../src/models/Role.js');
const { default: RoleAssignment } = await import('../src/models/RoleAssignment.js');
const { default: Permission } = await import('../src/models/Permission.js');
const { default: Partner } = await import('../src/models/Partner.js');
const { default: PartnerOperatorLink } = await import('../src/models/PartnerOperatorLink.js');
const { default: StatementLine } = await import('../src/models/StatementLine.js');
const { runWithTenant } = await import('../src/tenancy/context.js');
const { createApp } = await import('../src/app.js');
const { clearDomainHostCache } = await import('../src/middleware/tenantHost.js');
const { googleAuthConfig } = await import('../src/config/googleAuthConfig.js');
const { signStaffAccess } = await import('../src/services/staffSession.js');
const { aggregateTenantDailyStat } = await import('../src/services/tenantDailyStat.js');
const { default: userUniqueMigration } = await import('../migrations/0010_tenancy_user_unique_per_tenant.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_mo_t102_matrix';

const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const HOST1 = 'one.matrix.example.com';
const HOST2 = 'two.matrix.example.com';
const PLATFORM = '127.0.0.1';
const TENANTS = [[T1, HOST1], [T2, HOST2]];

// Test identities are built at runtime: the public tree carries no address literals.
const mailOf = (local) => [local, 'example.invalid'].join('@');
const SHARED_USERNAME = 'matrix_player';
const SHARED_EMAIL = mailOf('matrix.player');
const PASSWORD = 'Matrix#Pass123';
const WALLET = ethers.Wallet.createRandom();
const WALLET_ADDRESS = WALLET.address.toLowerCase();

let server;
let port;
const registered = new Map(); // tenantId string -> player id

/** Real HTTP request on 127.0.0.1 with a Host header; never follows redirects; a 5xx is a failure. */
function request(host, path, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { host };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        assert.ok(res.statusCode < 500, `${method} ${path} (Host: ${host}) answered ${res.statusCode}: ${text.slice(0, 400)}`);
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, text, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const tidOf = (accessToken) => jwt.decode(accessToken).tid;
const subOf = (accessToken) => String(jwt.decode(accessToken).id ?? jwt.decode(accessToken).sub);

async function walletSignIn(host, path = '/api/auth/wallet/login', token) {
  const nonce = await request(host, '/api/auth/wallet/nonce', { method: 'POST', body: { address: WALLET.address } });
  assert.equal(nonce.status, 200, nonce.text);
  const signature = await WALLET.signMessage(nonce.body.message);
  return request(host, path, {
    method: 'POST', token, body: { address: WALLET.address, message: nonce.body.message, signature },
  });
}

// ── Google's endpoints: the only network edge of the OAuth flow ────────────────
const realFetch = globalThis.fetch;
const googleProfiles = new Map(); // code -> profile
const googleTokenRequests = [];
function stubGoogleFetch(url, options) {
  const href = String(url);
  if (href === 'https://oauth2.googleapis.com/token') {
    const params = new URLSearchParams(options.body);
    googleTokenRequests.push(Object.fromEntries(params));
    const code = params.get('code');
    if (!googleProfiles.has(code)) return Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    return Promise.resolve(new Response(JSON.stringify({ access_token: `access-${code}` }), { status: 200 }));
  }
  if (href === 'https://www.googleapis.com/oauth2/v2/userinfo') {
    const code = String(options.headers.Authorization).replace('Bearer access-', '');
    return Promise.resolve(new Response(JSON.stringify(googleProfiles.get(code)), { status: 200 }));
  }
  return realFetch(url, options);
}

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  await userUniqueMigration.up();
  clearDomainHostCache();
  await Tenant.create([
    { _id: T1, key: 'matrix-one', name: 'Matrix One', status: 'active' },
    { _id: T2, key: 'matrix-two', name: 'Matrix Two', status: 'active' },
  ]);
  await Domain.create([
    { host: HOST1, tenantId: T1, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
    { host: HOST2, tenantId: T2, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
  ]);
  // Each operator registers its own Google client; no redirect URI is configured,
  // so the default must be derived from the tenant's own host.
  for (const [tenant, host] of TENANTS) {
    await runWithTenant(tenant, () => googleAuthConfig.update({
      enabled: 'true', clientId: `client-${host}`, clientSecret: `secret-${host}`,
    }, { tenantId: tenant }));
  }
  globalThis.fetch = stubGoogleFetch;

  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  port = server.address().port;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
  clearDomainHostCache();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('M1: same e-mail, username and wallet at T1 and T2', () => {
  test('registration with the same e-mail and username succeeds on both hosts', async () => {
    for (const [tenant, host] of TENANTS) {
      const res = await request(host, '/api/auth/register', { method: 'POST', body: {
        username: SHARED_USERNAME, email: SHARED_EMAIL, password: PASSWORD, acceptedTerms: true, acceptedKvkk: true,
      } });
      assert.equal(res.status, 201, res.text);
      assert.equal(tidOf(res.body.accessToken), String(tenant));
      registered.set(String(tenant), String(res.body.user._id ?? res.body.user.id));
    }
    assert.notEqual(registered.get(String(T1)), registered.get(String(T2)));
    // Same-tenant duplicates are still refused.
    const duplicate = await request(HOST1, '/api/auth/register', { method: 'POST', body: {
      username: SHARED_USERNAME, email: SHARED_EMAIL, password: PASSWORD, acceptedTerms: true, acceptedKvkk: true,
    } });
    assert.equal(duplicate.status, 409, duplicate.text);
    assert.equal(duplicate.body.error?.code, 'USER_EXISTS');
  });

  test('the same wallet links to the shared identity at each tenant', async () => {
    for (const [tenant, host] of TENANTS) {
      const login = await request(host, '/api/auth/login', { method: 'POST', body: { username: SHARED_USERNAME, password: PASSWORD } });
      assert.equal(login.status, 200, login.text);
      const link = await walletSignIn(host, '/api/auth/wallet/link', login.body.accessToken);
      assert.equal(link.status, 200, link.text);
      assert.equal(String(link.body.user.walletAddress).toLowerCase(), WALLET_ADDRESS);
      const stored = await runWithTenant(tenant, () => User.findOne({ walletAddress: WALLET_ADDRESS }).lean());
      assert.equal(String(stored._id), registered.get(String(tenant)));
    }
  });

  // Password login is by username; the shared e-mail is exercised by reset and Google (M2).
  test('password and wallet logins each land in the requesting host tenant', async () => {
    for (const [tenant, host] of TENANTS) {
      const own = registered.get(String(tenant));
      {
        const login = await request(host, '/api/auth/login', { method: 'POST', body: { username: SHARED_USERNAME, password: PASSWORD } });
        assert.equal(login.status, 200, login.text);
        assert.equal(tidOf(login.body.accessToken), String(tenant));
        assert.equal(String(login.body.user._id ?? login.body.user.id), own);
        const me = await request(host, '/api/users/me', { token: login.body.accessToken });
        assert.equal(me.status, 200, me.text);
        assert.equal(String(me.body.user?._id ?? me.body._id ?? me.body.user?.id), own);
        const otherHost = host === HOST1 ? HOST2 : HOST1;
        assert.equal((await request(otherHost, '/api/users/me', { token: login.body.accessToken })).status, 401);
      }
      const wallet = await walletSignIn(host);
      assert.equal(wallet.status, 200, wallet.text);
      assert.equal(tidOf(wallet.body.accessToken), String(tenant));
      assert.equal(String(wallet.body.user._id ?? wallet.body.user.id), own);
    }
    // No extra account was created by any of the logins.
    for (const [tenant] of TENANTS) {
      assert.equal(await runWithTenant(tenant, () => User.countDocuments({})), 1);
    }
  });

  test('a wallet nonce is bound to the host tenant that issued it', async () => {
    // Interleaved: the player opens both sites before signing either message.
    const nonce1 = await request(HOST1, '/api/auth/wallet/nonce', { method: 'POST', body: { address: WALLET.address } });
    const nonce2 = await request(HOST2, '/api/auth/wallet/nonce', { method: 'POST', body: { address: WALLET.address } });
    const signed1 = { address: WALLET.address, message: nonce1.body.message, signature: await WALLET.signMessage(nonce1.body.message) };
    const signed2 = { address: WALLET.address, message: nonce2.body.message, signature: await WALLET.signMessage(nonce2.body.message) };
    // A message signed for T1 is not accepted on T2's host.
    const replay = await request(HOST2, '/api/auth/wallet/login', { method: 'POST', body: signed1 });
    assert.equal(replay.status, 401, replay.text);
    assert.equal(replay.body.error?.code, 'INVALID_NONCE');
    for (const [tenant, host, signed] of [[T1, HOST1, signed1], [T2, HOST2, signed2]]) {
      const login = await request(host, '/api/auth/wallet/login', { method: 'POST', body: signed });
      assert.equal(login.status, 200, login.text);
      assert.equal(tidOf(login.body.accessToken), String(tenant));
      assert.equal(String(login.body.user._id ?? login.body.user.id), registered.get(String(tenant)));
    }
  });

  test('T9.1 F-2: the issued message names the host; a nonce relayed into another text is refused', async () => {
    const issued = await request(HOST1, '/api/auth/wallet/nonce', { method: 'POST', body: { address: WALLET.address, chainId: 421614 } });
    assert.equal(issued.status, 200, issued.text);
    const lines = issued.body.message.split('\n');
    assert.equal(lines[0], `${HOST1} wants you to sign in with your Ethereum account:`);
    assert.equal(lines[1], WALLET.address);
    assert.ok(lines.includes(`URI: http://${HOST1}`));
    assert.ok(lines.includes('Chain ID: 421614'));
    const nonce = lines.find((l) => l.startsWith('Nonce: ')).slice('Nonce: '.length);
    // Another operator (or a phishing page) fetched HOST1's nonce and had the wallet sign its own text.
    const relayedText = `${HOST2} wants you to sign in with your Ethereum account:\n${WALLET.address}\n\nNonce: ${nonce}`;
    const relayed = await request(HOST1, '/api/auth/wallet/login', {
      method: 'POST', body: { address: WALLET.address, message: relayedText, signature: await WALLET.signMessage(relayedText) },
    });
    assert.equal(relayed.status, 401, relayed.text);
    assert.equal(relayed.body.error?.code, 'INVALID_NONCE');
    // The issued text, signed verbatim, still signs in (the refused attempt did not use it up).
    const login = await request(HOST1, '/api/auth/wallet/login', {
      method: 'POST', body: { address: WALLET.address, message: issued.body.message, signature: await WALLET.signMessage(issued.body.message) },
    });
    assert.equal(login.status, 200, login.text);
    assert.equal(tidOf(login.body.accessToken), String(T1));
  });
});

describe('M2: password reset and OAuth resolve within the requesting host tenant', () => {
  test('forgot/reset password over HTTP touches only the requesting tenant', async () => {
    mails.length = 0;
    const forgot = await request(HOST1, '/api/auth/forgot-password', { method: 'POST', body: { email: SHARED_EMAIL } });
    assert.equal(forgot.status, 200, forgot.text);
    const resetUrl = new URL(forgot.body.devResetUrl);
    assert.equal(resetUrl.host, HOST1);
    const resetMail = mails.find((m) => m.event === 'user.passwordReset');
    assert.equal(String(resetMail.data.user._id), registered.get(String(T1)));
    const token = resetUrl.searchParams.get('token');
    const t2 = await runWithTenant(T2, () => User.findOne({}).select('+passwordResetToken').lean());
    assert.ok(!t2.passwordResetToken);

    const crossHost = await request(HOST2, '/api/auth/reset-password', { method: 'POST', body: { token, newPassword: 'Changed#Pass456' } });
    assert.equal(crossHost.status, 400, crossHost.text);
    assert.equal(crossHost.body.error?.code, 'INVALID_TOKEN');
    const reset = await request(HOST1, '/api/auth/reset-password', { method: 'POST', body: { token, newPassword: 'Changed#Pass456' } });
    assert.equal(reset.status, 200, reset.text);

    const newAtOne = await request(HOST1, '/api/auth/login', { method: 'POST', body: { username: SHARED_USERNAME, password: 'Changed#Pass456' } });
    assert.equal(newAtOne.status, 200, newAtOne.text);
    assert.equal(tidOf(newAtOne.body.accessToken), String(T1));
    const oldAtOne = await request(HOST1, '/api/auth/login', { method: 'POST', body: { username: SHARED_USERNAME, password: PASSWORD } });
    assert.equal(oldAtOne.status, 401, oldAtOne.text);
    const oldAtTwo = await request(HOST2, '/api/auth/login', { method: 'POST', body: { username: SHARED_USERNAME, password: PASSWORD } });
    assert.equal(oldAtTwo.status, 200, oldAtTwo.text);
    assert.equal(tidOf(oldAtTwo.body.accessToken), String(T2));
    const newAtTwo = await request(HOST2, '/api/auth/login', { method: 'POST', body: { username: SHARED_USERNAME, password: 'Changed#Pass456' } });
    assert.equal(newAtTwo.status, 401, newAtTwo.text);
  });

  test('Google login uses the host tenant client and lands on that tenant account', async () => {
    for (const [tenant, host] of TENANTS) {
      const start = await request(host, '/api/auth/google');
      assert.equal(start.status, 302, start.text);
      const authorize = new URL(start.headers.location);
      assert.equal(authorize.origin, 'https://accounts.google.com');
      assert.equal(authorize.searchParams.get('client_id'), `client-${host}`);
      assert.equal(authorize.searchParams.get('redirect_uri'), `https://${host}/api/auth/google/callback`);
      const state = authorize.searchParams.get('state');
      const code = `code-${host}`;
      googleProfiles.set(code, { id: 'shared-google-subject', email: SHARED_EMAIL, verified_email: true, name: 'Matrix Player' });

      const callback = await request(host, `/api/auth/google/callback?code=${encodeURIComponent(code)}&state=${state}`);
      assert.equal(callback.status, 302, callback.text);
      const landing = new URL(callback.headers.location);
      assert.equal(landing.host, host);
      assert.equal(landing.searchParams.get('error'), null, callback.headers.location);
      const accessToken = landing.searchParams.get('token');
      assert.equal(tidOf(accessToken), String(tenant));
      assert.equal(subOf(accessToken), registered.get(String(tenant)));
      const exchange = googleTokenRequests.at(-1);
      assert.equal(exchange.client_id, `client-${host}`);
      assert.equal(exchange.redirect_uri, `https://${host}/api/auth/google/callback`);
    }
    for (const [tenant] of TENANTS) {
      const linked = await runWithTenant(tenant, () => User.find({ googleId: 'shared-google-subject' }).lean());
      assert.deepEqual(linked.map((u) => String(u._id)), [registered.get(String(tenant))]);
    }
  });

  test('an OAuth state issued on one host is refused on the other host', async () => {
    const start = await request(HOST1, '/api/auth/google');
    const state = new URL(start.headers.location).searchParams.get('state');
    const code = 'code-cross-host';
    googleProfiles.set(code, { id: 'shared-google-subject', email: SHARED_EMAIL, verified_email: true });
    const tokenCalls = googleTokenRequests.length;
    const callback = await request(HOST2, `/api/auth/google/callback?code=${code}&state=${state}`);
    assert.equal(callback.status, 302);
    const landing = new URL(callback.headers.location);
    assert.equal(landing.host, HOST2);
    assert.equal(landing.searchParams.get('error'), 'INVALID_STATE');
    assert.equal(landing.searchParams.get('token'), null);
    // The code never reached Google: the state check runs first.
    assert.equal(googleTokenRequests.length, tokenCalls);
  });
});

// ── M5: billing, NGR and partner statements on custodial ledger fixtures ──────
const DAY = '2026-11-12';
const at = (hour) => new Date(`${DAY}T${String(hour).padStart(2, '0')}:00:00.000Z`);

/** Expected custodial figures of the ledger seeded by seedLedger(tenant, f). */
function expectedFigures(f) {
  return {
    deposits: 1500 * f, withdrawals: 200 * f,
    casinoTurnover: 500 * f, casinoGgr: 150 * f,
    sportsTurnover: 190 * f, sportsGgrRealized: 30 * f,
    bonusCost: 30 * f, chargebacks: 20 * f, chargebackCount: 1, activePlayers: 2,
  };
}
const FIGURE_FIELDS = Object.keys(expectedFigures(1));
const pick = (row) => Object.fromEntries(FIGURE_FIELDS.map((field) => [field, row[field]]));
/** NGR definition below: GGR - bonus - chargebacks - 10% tax on GGR; commission 25%. */
const expectedNgr = (f) => 180 * f - 30 * f - 20 * f - 18 * f;
const expectedCommission = (f) => expectedNgr(f) * 0.25;

/** Identical identities and ledger shape at every tenant; amounts scale with f. Bots are excluded. */
async function seedLedger(tenant, f) {
  return runWithTenant(tenant, async () => {
    const [a, b, bot] = await User.create([
      { username: 'ledger_a', email: mailOf('ledger.a'), password: PASSWORD },
      { username: 'ledger_b', email: mailOf('ledger.b'), password: PASSWORD },
      { username: 'ledger_bot', email: mailOf('ledger.bot'), password: PASSWORD, isBot: true },
    ]);
    const tx = (userId, type, amount, hour) => ({
      userId, type, amount, balanceBefore: 0, balanceAfter: Math.max(amount, 0), status: 'completed', currency: 'TRY', createdAt: at(hour),
    });
    await Transaction.create([
      tx(a._id, 'deposit', 1000 * f, 1), tx(b._id, 'deposit', 500 * f, 2), tx(bot._id, 'deposit', 9999, 2),
      tx(a._id, 'withdraw', -200 * f, 3), tx(a._id, 'bonus', 30 * f, 4), tx(b._id, 'chargeback', -20 * f, 5),
    ]);
    const round = (userId, bet, payout, hour) => ({
      userId, gameId: 'matrix-game', provider: 'matrix-provider', bet, payout, net: payout - bet,
      balanceBefore: 1000, balanceAfter: 1000 + payout - bet, currency: 'TRY', createdAt: at(hour),
    });
    await CasinoRound.create([round(a._id, 300 * f, 100 * f, 6), round(b._id, 200 * f, 250 * f, 7), round(bot._id, 5000, 0, 7)]);
    const eventId = new mongoose.Types.ObjectId();
    const bet = (userId, stake, potentialWin, status, hour) => ({
      userId, selections: [{ eventId }], type: 'single', stake, totalOdds: potentialWin / stake, potentialWin, status, currency: 'TRY', createdAt: at(hour),
    });
    await Bet.create([
      bet(a._id, 100 * f, 250 * f, 'lost', 8), bet(b._id, 50 * f, 120 * f, 'won', 9), bet(b._id, 40 * f, 80 * f, 'pending', 10),
    ]);
  });
}

describe('M5: billing, NGR and partner statements for custodial tenants', () => {
  let ownerToken;
  let ngrDefinitionId;
  const partners = {};
  const staffTokens = {};

  async function platform(path, options = {}) {
    return request(PLATFORM, path, { token: ownerToken, ...options });
  }

  test('per-tenant daily figures equal the single-tenant computation', async () => {
    await seedLedger(T1, 1);
    // Single-tenant baseline: T1 aggregated while it is the only tenant with a ledger.
    const alone = pick((await aggregateTenantDailyStat(T1, DAY)).toObject());
    assert.deepEqual(alone, expectedFigures(1));

    await seedLedger(T2, 3);
    const one = pick((await aggregateTenantDailyStat(T1, DAY)).toObject());
    const two = pick((await aggregateTenantDailyStat(T2, DAY)).toObject());
    assert.deepEqual(one, alone);
    assert.deepEqual(two, expectedFigures(3));
    assert.equal(await TenantDailyStat.countDocuments({ date: DAY }), 2);
  });

  test('statements and NGR per tenant are unchanged by sharing a partner', async () => {
    const owner = await StaffAccount.create({ email: mailOf('matrix.owner'), username: 'matrix_owner', password: 'pwd', status: 'active' });
    const permissionIds = await Promise.all([
      'platform:billing:manage', 'platform:billing:read', 'platform:partners:manage', 'platform:reports:read',
    ].map(async (key) => (await Permission.findOneAndUpdate(
      { key }, { $setOnInsert: { key, name: key, category: 'platform' } }, { upsert: true, new: true },
    ))._id));
    const role = await Role.create({ name: 'matrix_owner_role', displayName: 'Matrix owner', scopeType: 'platform', permissions: permissionIds });
    await RoleAssignment.create({ staffId: owner._id, roleId: role._id, scopeType: 'platform' });
    ownerToken = signStaffAccess(owner, { scopeType: 'platform', amr: ['pwd', 'otp'] });

    const definition = await platform('/api/platform/billing/ngr-definitions', { method: 'POST', body: {
      name: 'Matrix NGR', ggrComponents: ['casino', 'sports'], items: [
        { category: 'bonus', label: 'Bonus cost', enabled: true, source: 'stat_field', params: { field: 'bonusCost' } },
        { category: 'chargeback', label: 'Chargebacks', enabled: true, source: 'stat_field', params: { field: 'chargebacks' } },
        { category: 'tax', label: 'Gaming tax', enabled: true, source: 'rate', params: { target: 'ggr', rate: 0.10 } },
      ],
    } });
    assert.equal(definition.status, 201, definition.text);
    ngrDefinitionId = definition.body._id;
    const terms = { model: 'revshare_ngr', base: 'ngr', rate: 0.25, currency: 'TRY', ngrDefinitionId, ngrDefinitionVersion: 1 };

    const partnerPermission = await Permission.findOneAndUpdate(
      { key: 'partner:metrics:read' }, { $setOnInsert: { key: 'partner:metrics:read', name: 'partner:metrics:read', category: 'partner' } },
      { upsert: true, new: true },
    );
    for (const [key, tenants] of [['both', [T1, T2]], ['one', [T1]], ['two', [T2]]]) {
      const partner = await Partner.create({ key: `matrix-${key}`, name: `Matrix ${key}`, createdBy: owner._id });
      partners[key] = partner;
      await PartnerOperatorLink.create(tenants.map((tenantId) => ({
        partnerId: partner._id, tenantId, validFrom: new Date('2026-11-01T00:00:00.000Z'), commercialTerms: terms, createdBy: owner._id,
      })));
      const staff = await StaffAccount.create({ email: mailOf(`matrix.partner.${key}`), username: `matrix_partner_${key}`, password: 'pwd', status: 'active' });
      const partnerRole = await Role.create({
        name: `matrix_partner_${key}`, displayName: `Matrix partner ${key}`, scopeType: 'partner', scopeId: partner._id, permissions: [partnerPermission._id],
      });
      await RoleAssignment.create({ staffId: staff._id, roleId: partnerRole._id, scopeType: 'partner', scopeId: partner._id });
      staffTokens[key] = signStaffAccess(staff, { scopeType: 'partner', scopeId: partner._id, amr: ['pwd', 'otp'] });
    }

    const statements = {};
    const lines = {};
    for (const key of ['both', 'one', 'two']) {
      const generated = await platform('/api/platform/billing/statements/generate', { method: 'POST', body: {
        partnerId: partners[key]._id, periodStart: '2026-11-01', periodEnd: '2026-11-30',
      } });
      assert.equal(generated.status, 200, generated.text);
      assert.equal(generated.body.statements.length, 1);
      statements[key] = generated.body.statements[0];
      lines[key] = await StatementLine.find({ statementId: statements[key]._id }).lean();
    }

    const cents = (value) => Math.round(value * 100);
    assert.equal(cents(statements.one.grossAmount), cents(expectedCommission(1)));
    assert.equal(cents(statements.two.grossAmount), cents(expectedCommission(3)));
    assert.equal(cents(statements.both.grossAmount), cents(statements.one.grossAmount) + cents(statements.two.grossAmount));

    const comparable = (line) => ({
      tenantId: String(line.tenantId), date: line.date, baseMetric: line.baseMetric, baseAmount: line.baseAmount,
      rate: line.rate, amount: line.amount, ggr: line.metadata.ggr, ngr: line.metadata.ngr,
      deductions: line.metadata.deductions.map((d) => [d.category, d.amount]),
    });
    for (const [key, tenant, f] of [['one', T1, 1], ['two', T2, 3]]) {
      assert.equal(lines[key].length, 1);
      const shared = lines.both.filter((line) => String(line.tenantId) === String(tenant));
      assert.deepEqual(shared.map(comparable), lines[key].map(comparable));
      assert.equal(lines[key][0].metadata.ngr, expectedNgr(f));
      assert.deepEqual(lines[key][0].metadata.deductions.map((d) => d.amount), [30 * f, 20 * f, 18 * f]);
    }
    assert.equal(lines.both.length, 2);
  });

  test('cross-tenant report and partner metrics give each tenant its own totals', async () => {
    const report = await platform(`/api/platform/reports/cross-tenant?from=${DAY}&to=${DAY}&groupBy=tenant&currency=TRY`);
    assert.equal(report.status, 200, report.text);
    const rows = new Map(report.body.report.map((row) => [row.key, row]));
    for (const [key, f] of [['matrix-one', 1], ['matrix-two', 3]]) {
      const expected = expectedFigures(f);
      const row = rows.get(key);
      assert.ok(row, `report row ${key}`);
      assert.equal(row.casinoTurnover, expected.casinoTurnover);
      assert.equal(row.casinoGgr, expected.casinoGgr);
      assert.equal(row.sportsTurnover, expected.sportsTurnover);
      assert.equal(row.sportsGgrRealized, expected.sportsGgrRealized);
      assert.equal(row.totalGgr, expected.casinoGgr + expected.sportsGgrRealized);
    }
    assert.equal(report.body.totals.totalGgr, 180 * 1 + 180 * 3);

    for (const [tenant, single] of [[T1, 'one'], [T2, 'two']]) {
      const viaShared = await request(PLATFORM, `/api/partner/tenants/${tenant}/metrics?from=${DAY}&to=${DAY}`, { token: staffTokens.both });
      const viaSingle = await request(PLATFORM, `/api/partner/tenants/${tenant}/metrics?from=${DAY}&to=${DAY}`, { token: staffTokens[single] });
      assert.equal(viaShared.status, 200, viaShared.text);
      assert.equal(viaSingle.status, 200, viaSingle.text);
      assert.ok(viaShared.body.metrics, viaShared.text);
      assert.deepEqual(viaShared.body.metrics, viaSingle.body.metrics);
      const f = tenant === T1 ? 1 : 3;
      assert.equal(viaShared.body.metrics.casinoGgr, 150 * f);
      assert.equal(viaShared.body.metrics.deposits, 1500 * f);
    }
    const portfolio = await request(PLATFORM, `/api/partner/metrics?from=${DAY}&to=${DAY}`, { token: staffTokens.both });
    assert.equal(portfolio.status, 200, portfolio.text);
    assert.equal(portfolio.body.totals.casinoGgr, 150 * 4);
    assert.equal(portfolio.body.totals.deposits, 1500 * 4);
    // A partner of one tenant cannot read the other tenant's metrics.
    const foreign = await request(PLATFORM, `/api/partner/tenants/${T2}/metrics?from=${DAY}&to=${DAY}`, { token: staffTokens.one });
    assert.ok(foreign.status === 404 || foreign.status === 403 || foreign.body?.metrics === null, foreign.text);
  });
});
