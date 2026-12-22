/**
 * Geri döndürülebilir (reversible) sır şifreleme — AES-256-GCM.
 *
 * Neden bcrypt DEĞİL: `provider/models/Operator.js`'deki `apiKeySecretHash`
 * (bcrypt, User.password ile aynı desen) yalnızca DOĞRULAMA için yeterliydi
 * — ama bu sunucu aynı zamanda kendi operatörü gibi davranıp KENDİ isteklerini
 * imzalıyor (`services/inhouseProviderClient.js`), bunun için düz metne
 * ihtiyaç var. Bir yönlü hash'ten bu geri alınamaz. Bilinçli bir karar:
 * "tek yönlü hash, asla geri alınamaz" garantisinden geri adım — ama DB zaten
 * .env kadar güvenilir kabul ediliyor (JWT_SECRET gibi başka sırlar da düz
 * metin .env'de duruyor), ve bu iki tarafın (doğrulama + imzalama) AYNI sırra
 * ihtiyaç duyduğu self-referential (kendi kendine operatör) bir senaryo.
 */
import crypto from 'crypto';
import { readSecretSync } from '../config/secrets.js';
import { decryptWithKeyring, encryptWithKeyring, parseKeyring } from './secretKeyring.js';

// Key rotation (docs/product/02-yapilandirma.md): `OPERATOR_SECRET_ENCRYPTION_KEY` is the legacy key,
// `OPERATOR_SECRET_KEYRING` + `OPERATOR_SECRET_CURRENT_KEY_ID` add versioned keys (`utils/secretKeyring.js`).
// Without a current key id the stored form is byte-for-byte the legacy one. Keys are read on every call
// (env or credential file via `config/secrets.js`), so tests mutating process.env see changes immediately.
let cached = { raw: null, ring: null };

function keyring() {
  const raw = [
    readSecretSync('OPERATOR_SECRET_ENCRYPTION_KEY'),
    readSecretSync('OPERATOR_SECRET_KEYRING'),
    String(process.env.OPERATOR_SECRET_CURRENT_KEY_ID ?? '').trim(),
  ];
  const sig = JSON.stringify(raw);
  if (cached.raw !== sig) {
    cached = { raw: sig, ring: parseKeyring({ legacyKey: raw[0], keyring: raw[1], currentKeyId: raw[2] }) };
  }
  return cached.ring;
}

/**
 * Düz metni şifreleyip `iv.authTag.ciphertext` (base64, nokta ayraçlı) döner; `OPERATOR_SECRET_CURRENT_KEY_ID`
 * tanımlıysa `k:<id>:iv.authTag.ciphertext`. Yazacak anahtar yoksa throw eder (fail-closed).
 */
export function encryptSecret(plain) {
  return encryptWithKeyring(plain, keyring());
}

/**
 * Whether a secret can be written: a current keyring key, or the legacy key (env or credential file).
 * Use this instead of checking `process.env.OPERATOR_SECRET_ENCRYPTION_KEY` directly.
 */
export function hasEncryptionKey() {
  try {
    const ring = keyring();
    return Boolean(ring.currentId || ring.legacy);
  } catch {
    return false;
  }
}

/** `encryptSecret`'in tersini alır (iki biçim de). Bozuk/yanlış anahtarla şifrelenmiş payload'da throw eder. */
export function decryptSecret(payload) {
  return decryptWithKeyring(payload, keyring());
}

/** Sabit-zamanlı karşılaştırma — `provided` (kullanıcıdan gelen) ile şifreli saklanan değeri kıyaslar. */
export function secretsMatch(provided, encryptedStored) {
  try {
    const stored = decryptSecret(encryptedStored);
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(stored, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ─── Önekli saklama (`enc:v1:`) — User 2FA sırları, KYC ayarları vb. ───────
const PREFIX = 'enc:v1:';

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/** Düz metni `enc:v1:<payload>` olarak şifreler. Anahtar yoksa throw eder (yazma fail-closed). */
export function encryptSensitive(plain) {
  return PREFIX + encryptSecret(String(plain));
}

/** `enc:v1:` önekliyse çözer; öneksiz (legacy düz metin) değeri olduğu gibi döner. */
export function decryptSensitive(stored) {
  if (stored == null || stored === '') return null;
  return isEncryptedSecret(stored) ? decryptSecret(stored.slice(PREFIX.length)) : String(stored);
}
