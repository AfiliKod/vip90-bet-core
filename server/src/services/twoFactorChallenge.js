import jwt from 'jsonwebtoken';
import { readSecretSync } from '../config/secrets.js';
import crypto from 'node:crypto';
import { createError } from '../middleware/error.js';
import { getSharedStore } from '../scale/sharedStore.js';

// Şifre (veya cüzdan/sosyal) adımı geçen, 2FA'lı hesap için kısa ömürlü,
// tek kullanımlık "ikinci faktör bekleniyor" anahtarı. Bu token bir OTURUM
// DEĞİLDİR: purpose:'2fa' taşır ve requireAuth tarafından reddedilir.
// Single use, the attempt counter and the in-flight flag live in the shared store
// (scale/sharedStore.js): process memory on one server, Redis with REDIS_URL, so a
// challenge cannot be replayed on another instance and the 5-attempt limit counts
// every instance. The time limit is the JWT's exp. Async since the store moved out of process.
const TTL = '5m';
const TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// Store entries outlive the token by a minute, so an expired token is refused by its exp, not by a missing entry.
const STATE_TTL_MS = TTL_MS + 60_000;
const IN_FLIGHT_TTL_MS = 60_000;
const key = (jti, field) => `2fa:${jti}:${field}`;

// Challenge DISTINCT bir anahtarla imzalanır: JWT_SECRET ile doğrulayan hiçbir
// mevcut yer (socket, guestOnly, requireAuth...) bu token'ı oturum sanamaz.
export function challengeKey() {
  return crypto.createHash('sha256').update(`${readSecretSync('JWT_SECRET')}:2fa-challenge`).digest();
}

export function createChallengeToken(user, method) {
  return jwt.sign({
    id: String(user._id), purpose: '2fa', amr: [method],
    tokenVersion: user.tokenVersion || 0, jti: crypto.randomUUID(),
  }, challengeKey(), { expiresIn: TTL });
}

const isUsed = async (jti) => Boolean(await getSharedStore().get(key(jti, 'used')));
const attemptsOf = async (jti) => Number(await getSharedStore().get(key(jti, 'attempts'))) || 0;
const setUsed = (jti) => getSharedStore().set(key(jti, 'used'), '1', { ttlMs: STATE_TTL_MS });

export async function claimChallenge(token) {
  let payload;
  try { payload = jwt.verify(token, challengeKey()); }
  catch { throw createError(401, 'INVALID_CHALLENGE', 'Geçersiz doğrulama anahtarı'); }
  if (payload.purpose !== '2fa' || !payload.jti) throw createError(401, 'INVALID_CHALLENGE', 'Geçersiz doğrulama anahtarı');
  const { jti } = payload;
  if (await attemptsOf(jti) >= MAX_ATTEMPTS) { await setUsed(jti); throw createError(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla doğrulama denemesi'); }
  if (await isUsed(jti)) throw createError(401, 'CHALLENGE_USED', 'Doğrulama anahtarı kullanılmış');
  // The counter itself is atomic: concurrent claims on several instances still stop at MAX_ATTEMPTS.
  const { count } = await getSharedStore().incr(key(jti, 'attempts'), { ttlMs: STATE_TTL_MS });
  if (count > MAX_ATTEMPTS) { await setUsed(jti); throw createError(429, 'TOO_MANY_ATTEMPTS', 'Çok fazla doğrulama denemesi'); }
  return payload;
}

export async function markChallengeUsed(jti) { await setUsed(jti); }

export async function recordChallengeFailure(jti) {
  if (await attemptsOf(jti) >= MAX_ATTEMPTS) await setUsed(jti);
  return { locked: await isUsed(jti) };
}

// Eşzamanlı gönderimi engelle: claim'den hemen sonra (await öncesi) alınır.
// SET NX: exactly one request, on any instance, verifies a given challenge at a time.
export async function acquireChallenge(jti) {
  if (await isUsed(jti)) return false;
  return getSharedStore().set(key(jti, 'inflight'), '1', { ttlMs: IN_FLIGHT_TTL_MS, nx: true });
}
export async function releaseChallenge(jti) { await getSharedStore().del(key(jti, 'inflight')); }
