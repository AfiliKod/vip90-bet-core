#!/usr/bin/env node
/**
 * Snapshot cleanliness scanner.
 *
 * Proves a snapshot archive or local test database contains no personal data,
 * credentials or secrets. Fails on:
 *   - e-mails not on `example.com` / `*.example.com` or `*.test`
 *   - phone numbers
 *   - bcrypt / argon2 / scrypt / pbkdf2 hashes other than FIXED_TEST_PASSWORD_HASH
 *   - JWTs
 *   - private keys (`0x` + 64 hex, PEM private keys)
 *   - API-key-like strings (vendor prefixes, credentialed URIs, encrypted secrets,
 *     non-empty values in secret/token fields)
 *   - IPv4 and IPv6 addresses
 *   - AWS KMS ARNs
 *
 * CLI:
 *   node scripts/upgrade-harness/scan.mjs <archive|uri>
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BSON } from 'mongodb';
import { resolveSafeTestUri } from './guard.mjs';
import { readArchiveCollections, readDatabaseCollections } from './lib/archive.mjs';
import { FIXED_TEST_PASSWORD_HASH } from './lib/constants.mjs';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const BCRYPT_RE = /\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}/g;
const ARGON_RE = /\$argon2(?:i|d|id)\$v=\d+\$[^\s"']+/g;
const OTHER_KDF_RE = /\$(?:scrypt|pbkdf2-sha\d+)\$[^\s"']+/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const HEX_PRIVKEY_RE = /(?<![0-9a-fA-F])0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const PEM_PRIVKEY_RE = new RegExp('-----BEGIN [A-Z0-9 ]*' + 'PRIVATE KEY-----');
const KMS_ARN_RE = /\barn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:(?:key|alias)\/[^\s"']+/gi;

const E164_PHONE_RE = /(?<![\w+])\+[1-9]\d(?:[\s().-]?\d){6,14}(?!\w)/g;
const LOCAL_PHONE_RE =
  /(?<![\w\d])(?:0?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}|\([2-9]\d{2}\)\s?\d{3}[\s.-]\d{4})(?![\w\d])/g;

const IPV4_RE =
  /(?<![\w.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?![\w.])/g;

const IPV6_FULL_RE = /(?<![:\w])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![:\w])/g;
const IPV6_COMPRESSED_RE =
  /(?:^|(?<![:\w]))(?:(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}|:(?:(?::[0-9a-fA-F]{1,4}){1,7}|:))(?:(?![:\w])|$)/g;

const API_KEY_PATTERNS = [
  /\b(?:sk|pk|rk)_(?:live|test|prod)_[A-Za-z0-9]{10,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[bpasr]-[A-Za-z0-9-]{10,}\b/,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/,
  /\b(?:AC|SK|MG)[0-9a-fA-F]{32}\b/,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/,
  /\b(?:whsec|sec|tok|pat|apikey|api_key)_[A-Za-z0-9_-]{12,}\b/i,
  /\benc:v1:[A-Za-z0-9+/=.]{12,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}\b/,
  /(?:https?|mongodb(?:\+srv)?):\/\/[^/\s:@]+:[^/\s@]+@[^\s"']+/i,
];

const SECRET_FIELD_RE =
  /^(?:twoFactorSecret|twoFactorBackupCodes|backupCodes|backupCodesHash|secret|secretEnc|apiKey|apiSecret|apiKeySecret|apiKeySecretHash|privateKey|webhookSecret|signingSecret|clientSecret|merchantSecret|merchantKey|hmacSecret|accessToken|refreshToken|resetToken|passwordResetToken|emailVerificationToken|sessionToken|authToken|bearerToken|botToken|mnemonic|seedPhrase)$/i;

const PHONE_FIELD_RE = /^(?:phone|phoneNumber|mobile|senderNumber|fromNumber)$/i;
const SAFE_FAKE_PHONE_RE = /^(?:redacted-phone-[0-9a-f]{8,}|legacy-phone-[0-9a-z_-]+)$/i;

export function isAllowedEmailDomain(domain) {
  const lower = String(domain || '').toLowerCase();
  return lower === 'example.com' || lower.endsWith('.example.com') || lower.endsWith('.test');
}

function isBsonScalar(val) {
  return (
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof BSON.ObjectId ||
    val instanceof BSON.Binary ||
    val instanceof BSON.Decimal128 ||
    val instanceof BSON.Long ||
    val instanceof BSON.Int32 ||
    val instanceof BSON.Double ||
    val instanceof BSON.Timestamp ||
    Boolean(val?._bsontype)
  );
}

function redactSample(str) {
  const s = String(str);
  if (s.length <= 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/**
 * Scan a single string value and push findings into `findings`.
 */
export function scanStringValue(value, location, fieldName, findings) {
  if (typeof value !== 'string' || value.length === 0) return;

  if (fieldName && SECRET_FIELD_RE.test(fieldName)) {
    findings.push({
      category: 'api_key',
      location,
      detail: `non-empty secret field "${fieldName}" (${redactSample(value)})`,
    });
  }

  if (fieldName && PHONE_FIELD_RE.test(fieldName) && !SAFE_FAKE_PHONE_RE.test(value)) {
    findings.push({
      category: 'phone',
      location,
      detail: `unredacted phone field "${fieldName}" (${redactSample(value)})`,
    });
  }

  for (const m of value.matchAll(BCRYPT_RE)) {
    if (m[0] !== FIXED_TEST_PASSWORD_HASH) {
      findings.push({
        category: 'password_hash',
        location,
        detail: `non-test bcrypt hash (${redactSample(m[0])})`,
      });
    }
  }
  for (const m of value.matchAll(ARGON_RE)) {
    findings.push({
      category: 'password_hash',
      location,
      detail: `argon2 hash (${redactSample(m[0])})`,
    });
  }
  for (const m of value.matchAll(OTHER_KDF_RE)) {
    findings.push({
      category: 'password_hash',
      location,
      detail: `password hash (${redactSample(m[0])})`,
    });
  }

  // Skip running token/email regexes over the exact fixed bcrypt hash.
  if (value === FIXED_TEST_PASSWORD_HASH) return;

  for (const m of value.matchAll(EMAIL_RE)) {
    if (!isAllowedEmailDomain(m[1])) {
      findings.push({
        category: 'email',
        location,
        detail: `disallowed email domain "${m[1]}" (${redactSample(m[0])})`,
      });
    }
  }

  for (const m of value.matchAll(E164_PHONE_RE)) {
    findings.push({
      category: 'phone',
      location,
      detail: `E.164 phone number (${redactSample(m[0])})`,
    });
  }
  for (const m of value.matchAll(LOCAL_PHONE_RE)) {
    findings.push({
      category: 'phone',
      location,
      detail: `phone number (${redactSample(m[0])})`,
    });
  }

  for (const m of value.matchAll(JWT_RE)) {
    findings.push({
      category: 'jwt',
      location,
      detail: `JWT token (${redactSample(m[0])})`,
    });
  }

  for (const m of value.matchAll(HEX_PRIVKEY_RE)) {
    findings.push({
      category: 'private_key',
      location,
      detail: `0x+64hex private key (${redactSample(m[0])})`,
    });
  }
  if (PEM_PRIVKEY_RE.test(value)) {
    findings.push({
      category: 'private_key',
      location,
      detail: 'PEM private key block',
    });
  }

  for (const m of value.matchAll(KMS_ARN_RE)) {
    findings.push({
      category: 'kms_arn',
      location,
      detail: `AWS KMS ARN (${redactSample(m[0])})`,
    });
  }

  for (const re of API_KEY_PATTERNS) {
    const m = re.exec(value);
    if (m) {
      findings.push({
        category: 'api_key',
        location,
        detail: `API-key-like string (${redactSample(m[0])})`,
      });
      break;
    }
  }

  for (const m of value.matchAll(IPV4_RE)) {
    findings.push({
      category: 'ip_address',
      location,
      detail: `IPv4 address (${m[0]})`,
    });
  }
  for (const m of value.matchAll(IPV6_FULL_RE)) {
    findings.push({
      category: 'ip_address',
      location,
      detail: `IPv6 address (${m[0]})`,
    });
  }
  for (const m of value.matchAll(IPV6_COMPRESSED_RE)) {
    findings.push({
      category: 'ip_address',
      location,
      detail: `IPv6 address (${m[0]})`,
    });
  }
}

function walkDocument(node, location, fieldName, findings) {
  if (node == null) return;
  if (typeof node === 'string') {
    scanStringValue(node, location, fieldName, findings);
    return;
  }
  if (typeof node !== 'object' || isBsonScalar(node)) return;

  if (Array.isArray(node)) {
    if (fieldName && SECRET_FIELD_RE.test(fieldName) && node.length > 0) {
      findings.push({
        category: 'api_key',
        location,
        detail: `non-empty secret array "${fieldName}" (${node.length} item(s))`,
      });
    }
    if (fieldName === 'trialVerifiedNumbers' && node.length > 0) {
      for (let i = 0; i < node.length; i += 1) {
        if (typeof node[i] === 'string' && !SAFE_FAKE_PHONE_RE.test(node[i])) {
          findings.push({
            category: 'phone',
            location: `${location}[${i}]`,
            detail: `trialVerifiedNumbers entry (${redactSample(node[i])})`,
          });
        }
      }
    }
    for (let i = 0; i < node.length; i += 1) {
      walkDocument(node[i], `${location}[${i}]`, fieldName, findings);
    }
    return;
  }

  for (const [k, v] of Object.entries(node)) {
    if (k === '_id' || k === 'tenantId') continue;
    walkDocument(v, `${location}.${k}`, k, findings);
  }
}

/**
 * Scan an in-memory `{ [collName]: { documents } }` map.
 */
export function scanCollectionDocuments(collections) {
  const findings = [];
  let documentsScanned = 0;

  for (const [collName, entry] of Object.entries(collections)) {
    const docs = Array.isArray(entry) ? entry : (entry?.documents ?? []);
    if (collName.toLowerCase() === 'kycdocuments' && docs.length > 0) {
      findings.push({
        category: 'kyc_document',
        location: `${collName}[0]`,
        detail: `kycdocuments collection is non-empty (${docs.length} document(s))`,
      });
    }
    for (let i = 0; i < docs.length; i += 1) {
      documentsScanned += 1;
      const doc = docs[i];
      const idLabel = doc?._id != null ? String(doc._id) : String(i);
      walkDocument(doc, `${collName}[${idLabel}]`, null, findings);
    }
  }

  return {
    clean: findings.length === 0,
    collectionsScanned: Object.keys(collections).length,
    documentsScanned,
    findings,
  };
}

/**
 * Scan a snapshot archive on disk.
 */
export async function scanArchive(archivePath) {
  const parsed = readArchiveCollections(archivePath);
  return {
    target: archivePath,
    kind: parsed.kind,
    ...scanCollectionDocuments(parsed.collections),
  };
}

/**
 * Scan a local test database URI.
 */
export async function scanDatabase(uri, { env = process.env } = {}) {
  uri = await resolveSafeTestUri(uri, env);
  const snapshot = await readDatabaseCollections(uri, { env });
  return {
    target: uri,
    kind: 'database',
    ...scanCollectionDocuments(snapshot.collections),
  };
}

/**
 * Scan either a `mongodb://` URI or a filesystem archive path.
 */
export async function scanTarget(target, options = {}) {
  if (!target || typeof target !== 'string') {
    throw new Error('scanTarget requires an archive path or MongoDB URI');
  }
  if (/^mongodb(?:\+srv)?:\/\//i.test(target)) {
    return scanDatabase(target, options);
  }
  return scanArchive(path.resolve(target));
}

async function main() {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/upgrade-harness/scan.mjs <archive|uri>');
    process.exit(2);
  }
  try {
    const res = await scanTarget(target);
    if (!res.clean) {
      console.error(
        `[upgrade-harness] scan FAILED (${res.findings.length} finding(s) across ${res.documentsScanned} document(s)):`,
      );
      for (const f of res.findings.slice(0, 50)) {
        console.error(`  - [${f.category}] ${f.location}: ${f.detail}`);
      }
      if (res.findings.length > 50) {
        console.error(`  ... and ${res.findings.length - 50} more`);
      }
      process.exit(1);
    }
    console.log(
      `[upgrade-harness] scan CLEAN (${res.collectionsScanned} collection(s), ${res.documentsScanned} document(s)).`,
    );
  } catch (err) {
    console.error(`[upgrade-harness] scan error: ${err?.message || err}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
