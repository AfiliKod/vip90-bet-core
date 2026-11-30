/**
 * Rows U1 / U2: a legacy admin and a legacy player still sign in after the upgrade.
 *
 * Calls the real login controllers (`controllers/auth.js` `login` for players,
 * `controllers/staffAuth.js` `login` for staff) with an in-memory request/response inside the
 * default tenant, as the HTTP route does in single mode. A sign-in passes when the controller
 * answers with an access token, or with a second-factor challenge (the password was accepted
 * and the account's own 2FA continues). The calls write a `LoginAttempt` and `lastLoginAt`, so
 * run these checks after every state comparison.
 *
 * Needs `JWT_SECRET` / `JWT_REFRESH_SECRET` (the suite sets throwaway values).
 */
import { FIXED_TEST_PASSWORD } from '../lib/constants.mjs';
import { LEGACY_FIXTURE_CREDENTIALS } from '../fixtures/legacyBet2026_10.mjs';

const check = (name, ok, detail) => ({ name, ok: Boolean(ok), detail });

async function callController(fn, req) {
  let status = 200;
  let body = null;
  let error = null;
  const res = {
    cookie() { return res; },
    clearCookie() { return res; },
    status(code) { status = code; return res; },
    json(payload) { body = payload; return res; },
  };
  await fn(req, res, (err) => { error = err ?? null; });
  return { status: error?.status ?? error?.statusCode ?? status, body, error };
}

const fakeRequest = (extra) => ({
  ip: '127.0.0.1',
  headers: { 'user-agent': 'upgrade-harness' },
  cookies: {},
  ...extra,
});

const signedIn = ({ body, error }) => !error && Boolean(body?.accessToken || body?.requires2fa || body?.requires2faSetup);
const outcome = ({ body, error, status }) => (error ? `${status} ${error.code || error.message}` : body?.accessToken ? 'access token issued' : body?.requires2fa ? 'password accepted, 2FA challenge' : JSON.stringify(body));

/**
 * @param {{ admin?: { username: string, password: string, label?: string }, player?: { username: string, password: string, label?: string } }} accounts
 * @returns {Promise<Array<{ name: string, ok: boolean, detail: string }>>}
 */
export async function checkLegacyLogins({ admin, player }) {
  const { runWithTenant } = await import('../../../server/src/tenancy/context.js');
  const { default: Tenant } = await import('../../../server/src/models/Tenant.js');
  const { login: playerLogin } = await import('../../../server/src/controllers/auth.js');
  const { login: staffLogin } = await import('../../../server/src/controllers/staffAuth.js');
  const tenant = await Tenant.findOne({ isDefault: true }).select('_id').lean();
  const inTenant = (fn) => (tenant ? runWithTenant(tenant._id, fn) : fn());
  const checks = [];

  if (admin) {
    const ok = await inTenant(() => callController(staffLogin, fakeRequest({ body: { username: admin.username, password: admin.password } })));
    checks.push(check(`login:legacy-admin${admin.label ? `:${admin.label}` : ''}`, signedIn(ok), outcome(ok)));
    const wrong = await inTenant(() => callController(staffLogin, fakeRequest({ body: { username: admin.username, password: `${admin.password}-wrong` } })));
    checks.push(check('login:legacy-admin-wrong-password-refused', !signedIn(wrong) && wrong.status === 401, outcome(wrong)));
  }
  if (player) {
    const ok = await inTenant(() => callController(playerLogin, fakeRequest({ validated: { username: player.username, password: player.password } })));
    checks.push(check(`login:legacy-player${player.label ? `:${player.label}` : ''}`, signedIn(ok) && ok.body?.user && !('password' in ok.body.user), outcome(ok)));
    const wrong = await inTenant(() => callController(playerLogin, fakeRequest({ validated: { username: player.username, password: `${player.password}-wrong` } })));
    checks.push(check('login:legacy-player-wrong-password-refused', !signedIn(wrong) && wrong.status === 401, outcome(wrong)));
  }
  return checks;
}

/** The L1 fixture's legacy super admin and first player (known synthetic credentials). */
export const L1_ACCOUNTS = Object.freeze({
  admin: { username: LEGACY_FIXTURE_CREDENTIALS.superAdminUsername, password: LEGACY_FIXTURE_CREDENTIALS.superAdminPassword, label: 'L1 super admin' },
  player: { username: LEGACY_FIXTURE_CREDENTIALS.player1Username, password: LEGACY_FIXTURE_CREDENTIALS.player1Password, label: 'L1 player' },
});

/**
 * A sanitised snapshot (L2): every password is `FIXED_TEST_PASSWORD_HASH`, so any legacy staff
 * account and any active, verified, non-seed, non-bot player signs in with `FIXED_TEST_PASSWORD`.
 * @param {import('mongodb').Db} db
 */
export async function sanitisedAccounts(db) {
  const staff = await db.collection('staffaccounts').find({ status: 'active' }).sort({ _id: 1 }).limit(1).next();
  const player = await db.collection('users').find({
    role: 'user', isActive: { $ne: false }, isSeed: { $ne: true }, isBot: { $ne: true }, emailVerified: true,
  }).sort({ _id: 1 }).limit(1).next()
    ?? await db.collection('users').find({ role: 'user', isActive: { $ne: false }, isSeed: { $ne: true }, isBot: { $ne: true } })
      .sort({ _id: 1 }).limit(1).next();
  return {
    admin: staff ? { username: staff.username, password: FIXED_TEST_PASSWORD, label: 'sanitised staff' } : undefined,
    player: player ? { username: player.username, password: FIXED_TEST_PASSWORD, label: 'sanitised player' } : undefined,
  };
}

/** `--assert` entry for L1: the fixture's legacy accounts sign in. */
export async function runAssertions() {
  return checkLegacyLogins(L1_ACCOUNTS);
}

export default runAssertions;
