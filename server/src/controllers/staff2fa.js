import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { readSecretSync } from '../config/secrets.js';
import qrcode from 'qrcode';
import speakeasy from 'speakeasy';
import StaffAccount from '../models/StaffAccount.js';
import { createError } from '../middleware/error.js';
import { decryptSensitive, encryptSensitive } from '../utils/secretCrypto.js';
import { getSharedStore } from '../scale/sharedStore.js';

const CHALLENGE_TTL = '5m';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 5;
// The challenge's owner, attempt counter, used and in-flight flags live in the shared store
// (scale/sharedStore.js): process memory on one server, Redis with REDIS_URL, so a challenge issued by one
// instance is verified on another, cannot be replayed there, and the attempt limit counts every instance.
// Entries outlive the token by a minute, so an expired token is refused by its exp, not by a missing entry.
const CHALLENGE_STATE_TTL_MS = CHALLENGE_TTL_MS + 60_000;
const IN_FLIGHT_TTL_MS = 60_000;
const challengeKeyOf = (jti, field) => `staff2fa:${jti}:${field}`;

function staffChallengeKey() {
  return crypto.createHash('sha256')
    .update(`${readSecretSync('JWT_STAFF_SECRET')}:staff-2fa-challenge`)
    .digest();
}

function cleanCode(code) {
  return String(code ?? '').replace(/\s/g, '');
}

function hashBackupCode(code) {
  return crypto.createHash('sha256').update(cleanCode(code)).digest('hex');
}

function codesMatch(left, right) {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const challengeStore = () => getSharedStore();
const isUsed = async (jti) => Boolean(await challengeStore().get(challengeKeyOf(jti, 'used')));
const attemptsOf = async (jti) => Number(await challengeStore().get(challengeKeyOf(jti, 'attempts'))) || 0;
const setUsed = (jti) => challengeStore().set(challengeKeyOf(jti, 'used'), '1', { ttlMs: CHALLENGE_STATE_TTL_MS });
const releaseInFlight = (jti) => challengeStore().del(challengeKeyOf(jti, 'inflight'));

/** Claims the challenge for one verification: owner check, attempt limit, single use, one request at a time. */
async function assertUsableChallenge(payload) {
  const { jti } = payload;
  const owner = await challengeStore().get(challengeKeyOf(jti, 'staff'));
  if (!owner || owner !== String(payload.sub)) {
    throw createError(401, 'INVALID_CHALLENGE', 'Geçersiz doğrulama anahtarı');
  }
  if (await attemptsOf(jti) >= MAX_CHALLENGE_ATTEMPTS) {
    await setUsed(jti);
    throw createError(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla doğrulama denemesi');
  }
  if (await isUsed(jti)) {
    throw createError(401, 'CHALLENGE_USED', 'Doğrulama anahtarı kullanılmış');
  }
  // SET NX: exactly one request, on any instance, verifies a given challenge at a time.
  if (!(await challengeStore().set(challengeKeyOf(jti, 'inflight'), '1', { ttlMs: IN_FLIGHT_TTL_MS, nx: true }))) {
    throw createError(401, 'CHALLENGE_USED', 'Doğrulama anahtarı kullanılmış');
  }
  const { count } = await challengeStore().incr(challengeKeyOf(jti, 'attempts'), { ttlMs: CHALLENGE_STATE_TTL_MS });
  if (count > MAX_CHALLENGE_ATTEMPTS) {
    await setUsed(jti);
    await releaseInFlight(jti);
    throw createError(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla doğrulama denemesi');
  }
  return jti;
}

async function recordChallengeFailure(jti) {
  if (await attemptsOf(jti) >= MAX_CHALLENGE_ATTEMPTS) await setUsed(jti);
}

function requestStaffId(req) {
  const staffId = req.staff?.id;
  if (!staffId) throw createError(401, 'UNAUTHORIZED', 'Personel kimliği gerekli');
  return staffId;
}

/** Generate a staff TOTP secret and a standards-compatible OTPAuth URI. */
export function generateStaffSecret(staff) {
  const secret = speakeasy.generateSecret({ length: 32 }).base32;
  const label = `VIP90-Staff:${staff.email}`;
  const otpauthUrl = `otpauth://totp/${encodeURIComponent(label)}?secret=${encodeURIComponent(secret)}&issuer=VIP90-Platform`;
  return { secret, otpauthUrl };
}

/** Confirm a newly generated TOTP secret and persist its encrypted form. */
export async function confirmStaff2fa(staffId, { secret, token }) {
  const normalizedSecret = String(secret ?? '');
  const normalizedToken = cleanCode(token);
  if (!normalizedSecret || !normalizedToken
    || !speakeasy.totp.verify({ secret: normalizedSecret, encoding: 'base32', token: normalizedToken, window: 1 })) {
    throw createError(401, 'INVALID_2FA', 'Doğrulama kodu hatalı');
  }

  const staff = await StaffAccount.findById(staffId).select('+twoFactor.secretEnc +twoFactor.backupCodesHash');
  if (!staff || staff.status !== 'active') {
    throw createError(401, 'INVALID_STAFF', 'Geçersiz personel hesabı');
  }
  // An enabled second factor is never replaced through enrolment (a leaked setup token or session
  // could otherwise swap in the attacker's secret).
  if (staff.twoFactor?.enabled) throw createError(400, 'ALREADY_ENABLED', '2FA zaten aktif');

  const backupCodes = Array.from({ length: 8 }, () => crypto.randomBytes(8).toString('hex'));
  staff.twoFactor = {
    enabled: true,
    secretEnc: encryptSensitive(normalizedSecret),
    backupCodesHash: backupCodes.map(hashBackupCode),
  };
  // Enrolment ends every earlier token: the setup token and any password-only session.
  staff.tokenVersion = (staff.tokenVersion || 0) + 1;
  await staff.save();

  return { backupCodes };
}

/**
 * Create a short-lived, single-use token for the second half of staff login.
 * It deliberately uses a derived key, so it can never be accepted as a staff
 * access token even by an endpoint that verifies JWT_STAFF_SECRET directly.
 */
export async function createStaffChallengeToken(staffAccount, method) {
  const jti = crypto.randomUUID();
  await challengeStore().set(challengeKeyOf(jti, 'staff'), String(staffAccount._id), { ttlMs: CHALLENGE_STATE_TTL_MS });
  return jwt.sign({
    sub: String(staffAccount._id),
    typ: 'staff-challenge',
    purpose: 'staff-2fa',
    tv: staffAccount.tokenVersion || 0,
    method,
    jti,
  }, staffChallengeKey(), { expiresIn: CHALLENGE_TTL });
}

/** Verify a staff login challenge using a TOTP or an unused backup code. */
export async function verifyStaffChallenge(challengeToken, code) {
  let payload;
  try {
    payload = jwt.verify(challengeToken, staffChallengeKey());
  } catch {
    throw createError(401, 'INVALID_CHALLENGE', 'Geçersiz doğrulama anahtarı');
  }
  if (payload.typ !== 'staff-challenge' || payload.purpose !== 'staff-2fa' || !payload.sub || !payload.jti) {
    throw createError(401, 'INVALID_CHALLENGE', 'Geçersiz doğrulama anahtarı');
  }

  const challenge = await assertUsableChallenge(payload);
  try {
    const staff = await StaffAccount.findById(payload.sub)
      .select('+twoFactor.secretEnc +twoFactor.backupCodesHash');
    if (!staff || staff.status !== 'active' || !staff.twoFactor?.enabled
      || (staff.tokenVersion || 0) !== (payload.tv || 0)) {
      await setUsed(challenge);
      throw createError(401, 'INVALID_CHALLENGE', 'Geçersiz doğrulama anahtarı');
    }

    const normalizedCode = cleanCode(code);
    const secret = decryptSensitive(staff.twoFactor.secretEnc);
    const validTotp = secret && speakeasy.totp.verify({
      secret,
      encoding: 'base32',
      token: normalizedCode,
      window: 1,
    });

    if (!validTotp) {
      const suppliedHash = hashBackupCode(normalizedCode);
      const storedHash = staff.twoFactor.backupCodesHash.find((hash) => codesMatch(hash, suppliedHash));
      if (!storedHash) {
        await recordChallengeFailure(challenge);
        throw createError(401, 'INVALID_2FA', 'Doğrulama kodu hatalı');
      }

      // Conditional removal prevents the same backup code from satisfying two
      // concurrently issued challenges.
      const update = await StaffAccount.updateOne(
        { _id: staff._id, 'twoFactor.backupCodesHash': storedHash },
        { $pull: { 'twoFactor.backupCodesHash': storedHash } },
      );
      if (update.modifiedCount !== 1) {
        await recordChallengeFailure(challenge);
        throw createError(401, 'INVALID_2FA', 'Doğrulama kodu hatalı');
      }
    }

    await setUsed(challenge);
    return { staff, amr: ['pwd', 'otp'] };
  } finally {
    await releaseInFlight(challenge).catch(() => {});
  }
}

export async function setup2fa(req, res, next) {
  try {
    const staff = await StaffAccount.findById(requestStaffId(req));
    if (!staff || staff.status !== 'active') throw createError(401, 'INVALID_STAFF', 'Geçersiz personel hesabı');
    if (staff.twoFactor?.enabled) throw createError(400, 'ALREADY_ENABLED', '2FA zaten aktif');

    const { secret, otpauthUrl } = generateStaffSecret(staff);
    const qrDataUrl = await qrcode.toDataURL(otpauthUrl);
    res.json({ secret, otpauthUrl, qrDataUrl });
  } catch (error) { next(error); }
}

export async function confirm2fa(req, res, next) {
  try {
    const { backupCodes } = await confirmStaff2fa(requestStaffId(req), req.body || {});
    res.json({ enabled: true, backupCodes });
  } catch (error) { next(error); }
}

