import jwt from 'jsonwebtoken';
import { readSecretSync } from '../config/secrets.js';
import StaffAccount from '../models/StaffAccount.js';
import { getSharedStore } from '../scale/sharedStore.js';

const STAFF_AUTH_CACHE_TTL = 30_000;
const staffAuthCache = new Map();
// Several app servers: a revocation drops the entry on every instance (shared store pub/sub), like the
// player token-version cache (middleware/auth.js).
export const STAFF_AUTH_INVALIDATE_CHANNEL = 'auth:staff-version:invalidate';
let invalidationSub = null;
function subscribeStaffInvalidations() {
  if (invalidationSub) return;
  invalidationSub = getSharedStore()
    .subscribe(STAFF_AUTH_INVALIDATE_CHANNEL, (staffId) => { staffAuthCache.delete(String(staffId)); })
    .catch((e) => {
      invalidationSub = null;
      console.warn(`[staff-auth] invalidation channel unavailable: ${e?.message || e}`);
    });
}

function staffAccessSecret() {
  return readSecretSync('JWT_STAFF_SECRET') || readSecretSync('JWT_SECRET');
}

function staffRefreshSecret() {
  return readSecretSync('JWT_STAFF_REFRESH_SECRET') || readSecretSync('JWT_REFRESH_SECRET') || readSecretSync('JWT_STAFF_SECRET');
}

export function signStaffAccess(staffAccount, { scopeType, scopeId = null, amr = ['pwd'] }) {
  return jwt.sign(
    {
      sub: staffAccount._id,
      typ: 'staff',
      scp: scopeType,
      sid: scopeId,
      tv: staffAccount.tokenVersion || 0,
      aud: 'staff',
      amr,
    },
    staffAccessSecret(),
    { expiresIn: '15m' }
  );
}

export function signStaffRefresh(staffAccount) {
  return jwt.sign(
    {
      sub: staffAccount._id,
      typ: 'staff',
      family: staffAccount.tokenVersion || 0,
      aud: 'staff-refresh',
    },
    staffRefreshSecret(),
    { expiresIn: '7d' }
  );
}

export function verifyStaffAccess(token) {
  return jwt.verify(token, staffAccessSecret(), { audience: 'staff' });
}

/**
 * Verify the short-lived token that /login returns as `setupToken` when a staff account must enrol a
 * second factor first. It authorises only the 2FA setup and confirm endpoints; it carries no `aud`, so
 * verifyStaffAccess (audience "staff") never accepts it as a session.
 */
export function verifyStaffSetupToken(token) {
  const payload = jwt.verify(token, staffAccessSecret());
  if (payload.typ !== 'staff-setup' || payload.purpose !== 'staff-2fa-setup' || !payload.sub || payload.aud) {
    throw new Error('not a staff setup token');
  }
  return payload;
}

export function verifyStaffRefresh(token) {
  return jwt.verify(token, staffRefreshSecret(), { audience: 'staff-refresh' });
}

export function setStaffRefreshCookie(res, token) {
  res.cookie('staffRefreshToken', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/staff/auth',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export async function invalidateStaffTokens(staffId) {
  await StaffAccount.findByIdAndUpdate(staffId, { $inc: { tokenVersion: 1 } });
  staffAuthCache.delete(String(staffId));
  getSharedStore().publish(STAFF_AUTH_INVALIDATE_CHANNEL, String(staffId))
    .catch((e) => console.warn(`[staff-auth] invalidation not published: ${e?.message || e}`));
}

/**
 * Token version and revocation of a staff account, cached for 30 s per process.
 * `minVersion` is the version the presented token carries: versions only grow (login, refresh and
 * revocation each increment it), so a cached version below it is stale and is read again. Without
 * this, a session issued by login or refresh was refused for up to 30 s after the previous one was used.
 */
export async function getStaffAuthState(staffId, { minVersion = 0 } = {}) {
  subscribeStaffInvalidations();
  const cacheKey = String(staffId);
  const cached = staffAuthCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < STAFF_AUTH_CACHE_TTL && cached.version >= minVersion) {
    return { version: cached.version, revoked: cached.revoked };
  }

  const staff = await StaffAccount.findById(staffId).select('tokenVersion status').lean();
  const state = {
    version: staff?.tokenVersion ?? 0,
    revoked: !staff || staff.status !== 'active',
    ts: Date.now(),
  };
  staffAuthCache.set(cacheKey, state);
  return { version: state.version, revoked: state.revoked };
}
