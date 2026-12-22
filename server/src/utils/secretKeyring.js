/**
 * A versioned keyring for the AES-256-GCM secrets of `utils/secretCrypto.js` (panel-saved provider secrets,
 * users' and staff 2FA secrets and backup codes, KYC provider secrets, wallet screening credentials).
 * Pure: `node:crypto` only.
 *
 * Until this keyring existed every value was encrypted with the one key `OPERATOR_SECRET_ENCRYPTION_KEY`, in the
 * form `<iv>.<authTag>.<ciphertext>` (base64), and the key could never be rotated. Now:
 *
 * - `OPERATOR_SECRET_ENCRYPTION_KEY` stays the **legacy key**: it decrypts every value without a key id.
 * - `OPERATOR_SECRET_KEYRING` lists versioned keys, `id:hex64[,id:hex64…]` (ids `[A-Za-z0-9_-]`, 1–32 chars,
 *   `legacy` reserved).
 * - `OPERATOR_SECRET_CURRENT_KEY_ID` names the keyring key new values are written with. They are stored as
 *   `k:<id>:<iv>.<authTag>.<ciphertext>`; base64 has no `:`, so a value with an id can never be read as a legacy
 *   one. The `enc:v1:` marker of `encryptSensitive` is unchanged and wraps either form.
 *
 * **Opt-in.** Without `OPERATOR_SECRET_CURRENT_KEY_ID` nothing changes: writes use the legacy key and the legacy
 * form, byte for byte as before, so a rollback to an older release reads everything. Once a current id is set,
 * new writes carry it and an older release can no longer read them.
 * `server/scripts/reencrypt-secrets.mjs` moves stored values to the current key (dry run by default).
 */
import crypto from 'node:crypto';

const ALGO = 'aes-256-gcm';
export const LEGACY_KEY_ID = 'legacy';
export const VERSIONED_PREFIX = 'k:';
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const HEX64_RE = /^[0-9a-fA-F]{64}$/;
// `<iv 12 bytes>.<authTag 16 bytes>.<ciphertext>` in base64: the exact shape `seal` writes (and always wrote).
const PAYLOAD_RE = /^([A-Za-z0-9+/]{16})\.([A-Za-z0-9+/]{22}==)\.((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/;

function keyFromHex(hex, what) {
  const v = String(hex ?? '').trim();
  if (!HEX64_RE.test(v)) throw new Error(`${what} must be 32 bytes as 64 hex characters`);
  return Buffer.from(v, 'hex');
}

/**
 * Builds a keyring from the three settings (values, not names).
 *
 * @param {{ legacyKey?: string, keyring?: string, currentKeyId?: string }} [cfg]
 * @returns {{ legacy: Buffer|null, keys: Map<string, Buffer>, currentId: string|null }}
 */
export function parseKeyring({ legacyKey, keyring, currentKeyId } = {}) {
  const legacy = String(legacyKey ?? '').trim() ? keyFromHex(legacyKey, 'OPERATOR_SECRET_ENCRYPTION_KEY') : null;
  const keys = new Map();
  for (const entry of String(keyring ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const i = entry.indexOf(':');
    const id = i > 0 ? entry.slice(0, i) : '';
    if (!ID_RE.test(id) || id === LEGACY_KEY_ID) {
      throw new Error('OPERATOR_SECRET_KEYRING: every entry is id:hex64 with an id of 1–32 [A-Za-z0-9_-] characters (not "legacy")');
    }
    if (keys.has(id)) throw new Error(`OPERATOR_SECRET_KEYRING lists key id ${id} twice`);
    keys.set(id, keyFromHex(entry.slice(i + 1), `OPERATOR_SECRET_KEYRING key ${id}`));
  }
  const current = String(currentKeyId ?? '').trim() || null;
  if (current && !keys.has(current)) {
    throw new Error(`OPERATOR_SECRET_CURRENT_KEY_ID ${current} is not in OPERATOR_SECRET_KEYRING`);
  }
  const all = [...keys.values(), ...(legacy ? [legacy] : [])].map((k) => k.toString('hex'));
  if (new Set(all).size !== all.length) throw new Error('OPERATOR_SECRET_KEYRING: two key ids share the same key');
  return { legacy, keys, currentId: current };
}

/** The key id a stored payload names: `legacy` for the unversioned form, `null` when it is not a payload. */
export function payloadKeyId(payload) {
  const s = String(payload ?? '');
  if (s.startsWith(VERSIONED_PREFIX)) {
    const rest = s.slice(VERSIONED_PREFIX.length);
    const i = rest.indexOf(':');
    const id = i > 0 ? rest.slice(0, i) : '';
    return ID_RE.test(id) && PAYLOAD_RE.test(rest.slice(i + 1)) ? id : null;
  }
  return PAYLOAD_RE.test(s) ? LEGACY_KEY_ID : null;
}

function seal(plain, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((b) => b.toString('base64')).join('.');
}

function decipher(ivB64, tagB64, dataB64, key) {
  const d = crypto.createDecipheriv(ALGO, key, Buffer.from(ivB64, 'base64'));
  d.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([d.update(Buffer.from(dataB64, 'base64')), d.final()]).toString('utf8');
}

/** The legacy reader, exactly as `decryptSecret` always parsed (first three dot-separated parts, all non-empty). */
function openLegacy(payload, key) {
  const [ivB64, tagB64, dataB64] = String(payload).split('.');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('Geçersiz şifreli payload biçimi');
  return decipher(ivB64, tagB64, dataB64, key);
}

function openVersioned(body, key) {
  const m = PAYLOAD_RE.exec(body);
  if (!m) throw new Error('Geçersiz şifreli payload biçimi');
  return decipher(m[1], m[2], m[3], key);
}

/**
 * Encrypts with the current key (`k:<id>:…`), or with the legacy key in the legacy form when no current id is
 * set. Throws when there is no key to write with (fail closed).
 */
export function encryptWithKeyring(plain, ring) {
  if (ring.currentId) return `${VERSIONED_PREFIX}${ring.currentId}:${seal(plain, ring.keys.get(ring.currentId))}`;
  if (!ring.legacy) throw new Error('OPERATOR_SECRET_ENCRYPTION_KEY tanımlı değil (.env) — 64 hex karakter (32 byte) olmalı.');
  return seal(plain, ring.legacy);
}

/**
 * Decrypts either form with the key it names: `k:<id>:…` with that keyring key, anything else with the legacy key
 * and the legacy parser. Throws on an unknown key id, a bad payload or a wrong key.
 */
export function decryptWithKeyring(payload, ring) {
  const s = String(payload ?? '');
  if (!s.startsWith(VERSIONED_PREFIX)) {
    if (!ring.legacy) throw new Error('OPERATOR_SECRET_ENCRYPTION_KEY tanımlı değil (.env) — 64 hex karakter (32 byte) olmalı.');
    return openLegacy(s, ring.legacy);
  }
  const id = payloadKeyId(s);
  if (id === null) throw new Error('Geçersiz şifreli payload biçimi');
  const key = ring.keys.get(id);
  if (!key) throw new Error(`secret encrypted with key id ${id}, which is not in OPERATOR_SECRET_KEYRING`);
  return openVersioned(s.slice(VERSIONED_PREFIX.length + id.length + 1), key);
}

/** Whether a stored payload should be re-encrypted: a current id is set and the payload uses another key. */
export function needsReencryption(payload, ring) {
  const id = payloadKeyId(payload);
  return Boolean(ring.currentId) && id !== null && id !== ring.currentId;
}

/** The marker `encryptSensitive` puts in front of a payload (`utils/secretCrypto.js`). */
export const SENSITIVE_PREFIX = 'enc:v1:';

/**
 * What re-encryption would do with one stored value (`enc:v1:`-wrapped or bare payload), for
 * `scripts/reencrypt-secrets.mjs`. Never throws and never returns the plaintext.
 *
 * @returns {{ status: 'not-encrypted'|'no-current-key'|'current'|'undecryptable'|'reencrypt', keyId?: string,
 *   value?: string, error?: string }} — `value` (the new stored value) only for `reencrypt`
 */
export function reencryptStored(stored, ring) {
  if (typeof stored !== 'string' || !stored) return { status: 'not-encrypted' };
  const wrapped = stored.startsWith(SENSITIVE_PREFIX);
  const body = wrapped ? stored.slice(SENSITIVE_PREFIX.length) : stored;
  const keyId = payloadKeyId(body);
  if (keyId === null) return { status: 'not-encrypted' };
  if (!ring.currentId) return { status: 'no-current-key', keyId };
  if (keyId === ring.currentId) return { status: 'current', keyId };
  let plain;
  try {
    plain = decryptWithKeyring(body, ring);
  } catch (e) {
    return { status: 'undecryptable', keyId, error: e?.message || String(e) };
  }
  return { status: 'reencrypt', keyId, value: (wrapped ? SENSITIVE_PREFIX : '') + encryptWithKeyring(plain, ring) };
}
