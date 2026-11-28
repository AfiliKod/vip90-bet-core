#!/usr/bin/env node
/**
 * Snapshot sanitiser.
 *
 * Copies a local test database into a sanitised snapshot archive while removing
 * personal data, credentials and secrets:
 *   - users: username, email, phone, names, birth date, address, IP, device ids,
 *     OAuth ids, wallet addresses -> deterministic fake values keeping uniqueness;
 *     password -> FIXED_TEST_PASSWORD_HASH; 2FA secrets/backup codes/tokens/reset
 *     tokens removed; IP fields nulled.
 *   - staffaccounts: deterministic fake username/email, FIXED_TEST_PASSWORD_HASH,
 *     2FA cleared, IP nulled.
 *   - sessions / refresh tokens / reset tokens / KYC documents: documents removed
 *     (index definitions preserved).
 *   - settings / operators / integrations / smssenders: provider, PSP and API keys
 *     and secrets removed.
 *   - chat / ticket / log / payment collections: free-text messages replaced,
 *     emails/phones/txHashes/wallets deterministically faked, IP fields nulled.
 *   - unknown collections: structure, _id, tenantId, timestamps, amounts, statuses
 *     and index definitions kept; secret-looking string values dropped and stray
 *     PII/IPs scrubbed.
 *
 * Always runs `scan.mjs` on the staged archive at the end and refuses to write
 * `<outArchive>` if any finding remains.
 *
 * CLI:
 *   node scripts/upgrade-harness/sanitise.mjs <sourceUri> <outArchive>
 */
import crypto from 'node:crypto';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BSON, MongoClient } from 'mongodb';
import { resolveSafeTestUri } from './guard.mjs';
import {
  dumpDatabase,
  hasMongoDump,
  readDatabaseCollections,
  writeCollectionsToDatabase,
  writeDriverArchive,
} from './lib/archive.mjs';
import { FIXED_TEST_PASSWORD_HASH } from './lib/constants.mjs';
import { dbNameOf, withDbName } from './lib/uri.mjs';
import { isAllowedEmailDomain, scanArchive } from './scan.mjs';

export class SanitiseVerificationError extends Error {
  constructor(findings) {
    super(
      `[upgrade-harness] sanitised output failed cleanliness scan (${findings.length} finding(s)); archive was NOT written`,
    );
    this.name = 'SanitiseVerificationError';
    this.findings = findings;
  }
}

const DROPPED_DOC_COLLECTIONS = new Set([
  'kycdocuments',
  'sessions',
  'refreshtokens',
  'refresh_tokens',
  'tokens',
  'passwordresets',
  'password_resets',
  'oauthsessions',
  'otptokens',
]);

function isIpFieldName(key) {
  if (!key) return false;
  if (/^(?:ip|ip_?address|forwarded_?for|x_forwarded_for)$/i.test(key)) return true;
  if (/_(?:ip|ip_address)$/i.test(key)) return true;
  if (/[a-z0-9](?:Ip|IP|IpAddress|IPAddress)$/.test(key)) return true;
  return false;
}
const IP_LIST_KEY_RE = /^(?:ipAllowlist|allowedIps|whitelistedIps|trustedIps)$/i;

const SECRET_KEY_RE =
  /^(?:twoFactorSecret|twoFactorBackupCodes|backupCodes|backupCodesHash|secret|secretEnc|apiKey|apiSecret|apiKeySecret|apiKeySecretHash|privateKey|webhookSecret|signingSecret|clientSecret|merchantSecret|merchantKey|hmacSecret|accessToken|refreshToken|refreshTokens|resetToken|passwordResetToken|emailVerificationToken|sessionToken|authToken|bearerToken|botToken|kmsKeyArn|kmsArn|dsn|mnemonic|seedPhrase|otpSecret)$/i;

const PASSWORD_KEY_RE = /^(?:password|passwordHash|hashedPassword)$/i;
const SETTING_SECRET_KEY_RE =
  /(?:secret|token|apikey|api_key|password|private|webhook|dsn|smtp|mailtrap|twilio|sumsub|slikair|turnstile\.secret|telegram|license|mnemonic|seed_phrase|encryption|kms|client_secret|merchant_key)/i;

const EMAIL_SUBSTR_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const E164_SUBSTR_RE = /(?<![\w+])\+[1-9]\d(?:[\s().-]?\d){6,14}(?!\w)/g;
const LOCAL_PHONE_SUBSTR_RE =
  /(?<![\w\d])(?:0?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}|\([2-9]\d{2}\)\s?\d{3}[\s.-]\d{4})(?![\w\d])/g;
const IPV4_SUBSTR_RE =
  /(?<![\w.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?![\w.])/g;
const IPV6_FULL_SUBSTR_RE = /(?<![:\w])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![:\w])/g;
const IPV6_COMP_SUBSTR_RE =
  /(?:^|(?<![:\w]))(?:(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}|:(?:(?::[0-9a-fA-F]{1,4}){1,7}|:))(?:(?![:\w])|$)/g;
const TR_IBAN_RE = /\bTR\d{2}(?: ?\d{4}){5} ?\d{2}\b/g;

const SECRET_VALUE_PATTERNS = [
  /\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}/,
  /\$argon2(?:i|d|id)\$v=\d+\$[^\s"']+/,
  /\$(?:scrypt|pbkdf2-sha\d+)\$[^\s"']+/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /(?<![0-9a-fA-F])0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/,
  new RegExp('-----BEGIN [A-Z0-9 ]*' + 'PRIVATE KEY-----'),
  /\barn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:(?:key|alias)\/[^\s"']+/i,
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

/**
 * Looks like a high-entropy random token/secret (32+ chars without spaces, mixed
 * classes, not a 24-hex ObjectId, UUID, or our own synthetic prefix).
 */
function looksLikeHighEntropySecret(s) {
  if (s.length < 32 || /\s/.test(s)) return false;
  if (/^[0-9a-f]{24}$/i.test(s)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return false;
  if (/^(?:0x0000(?:cafe|dead)|tx_sanitised_|redacted-phone-|user_|staff_|puc_|gid_|tg_|dev_|sumsub_)/.test(s)) {
    return false;
  }
  if (/^[a-z0-9_.:-]+$/i.test(s) && /[_.:-]/.test(s) && !/[A-Z]/.test(s) && s.length < 64) {
    // Slug, index name, permission key or migration identifier.
    return false;
  }
  const hasLower = /[a-z]/.test(s);
  const hasUpper = /[A-Z]/.test(s);
  const hasDigit = /\d/.test(s);
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit);
  if (classes >= 3 && /^[A-Za-z0-9+/=_-]{32,}$/.test(s)) return true;
  if (/^[0-9a-f]{64,}$/i.test(s)) return true;
  return false;
}

export function createSanitiser({ salt = crypto.randomBytes(32) } = {}) {
  const key = Buffer.isBuffer(salt) ? salt : Buffer.from(String(salt), 'utf8');

  function detBytes(domain, value) {
    return crypto.createHmac('sha256', key).update(`${domain}:${String(value ?? '')}`).digest();
  }

  function detHex(domain, value, hexLen = 12) {
    return detBytes(domain, value).toString('hex').slice(0, hexLen);
  }

  function fakeUsername(value, prefix = 'user') {
    return `${prefix}_${detHex('username', String(value ?? '').toLowerCase(), 12)}`;
  }

  function fakeEmail(value, prefix = 'user') {
    return `${prefix}_${detHex('email', String(value ?? '').trim().toLowerCase(), 12)}@sanitised.example.com`;
  }

  function fakePhone(value) {
    return `redacted-phone-${detHex('phone', String(value ?? '').trim(), 12)}`;
  }

  function fakeWallet(value, marker = 'cafe') {
    return `0x0000${marker}${detHex('wallet', String(value ?? '').trim().toLowerCase(), 32)}`;
  }

  function fakeBirthDate(value) {
    const b = detBytes('dob', value instanceof Date ? value.toISOString() : String(value));
    const year = 1970 + (b[0] % 30);
    const month = b[1] % 12;
    const day = 1 + (b[2] % 28);
    return new Date(Date.UTC(year, month, day));
  }

  function fakeHost(value) {
    return `host-${detHex('host', String(value ?? '').toLowerCase(), 10)}.example.com`;
  }

  function scrubFreeString(str, fieldName = '') {
    if (typeof str !== 'string' || str.length === 0) return str;
    if (str === FIXED_TEST_PASSWORD_HASH) return str;

    if (SECRET_VALUE_PATTERNS.some((re) => re.test(str))) {
      return '';
    }
    if (looksLikeHighEntropySecret(str)) {
      return '';
    }

    let out = str;
    out = out.replace(EMAIL_SUBSTR_RE, (full, domain) =>
      isAllowedEmailDomain(domain) ? full : fakeEmail(full, 'addr'),
    );
    out = out.replace(E164_SUBSTR_RE, (m) => fakePhone(m));
    out = out.replace(LOCAL_PHONE_SUBSTR_RE, (m) => fakePhone(m));
    out = out.replace(TR_IBAN_RE, 'REDACTED_IBAN');
    out = out.replace(IPV4_SUBSTR_RE, 'redacted-ip');
    out = out.replace(IPV6_FULL_SUBSTR_RE, 'redacted-ipv6');
    out = out.replace(IPV6_COMP_SUBSTR_RE, 'redacted-ipv6');

    if (fieldName && /^(?:phone|phoneNumber|mobile|senderNumber|fromNumber)$/i.test(fieldName)) {
      if (!/^redacted-phone-[0-9a-f]+$/.test(out)) return fakePhone(str);
    }
    return out;
  }

  function scrubNode(node, fieldName = '') {
    if (node == null) return node;
    if (typeof node === 'string') {
      if (isIpFieldName(fieldName)) return null;
      if (PASSWORD_KEY_RE.test(fieldName)) return FIXED_TEST_PASSWORD_HASH;
      if (SECRET_KEY_RE.test(fieldName)) return null;
      return scrubFreeString(node, fieldName);
    }
    if (typeof node !== 'object' || isBsonScalar(node)) return node;

    if (Array.isArray(node)) {
      if (IP_LIST_KEY_RE.test(fieldName) || SECRET_KEY_RE.test(fieldName)) return [];
      return node.map((item) => scrubNode(item, fieldName));
    }

    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === '_id' || k === 'tenantId') {
        out[k] = v;
        continue;
      }
      if (isIpFieldName(k)) {
        out[k] = null;
        continue;
      }
      if (IP_LIST_KEY_RE.test(k)) {
        out[k] = [];
        continue;
      }
      if (PASSWORD_KEY_RE.test(k)) {
        out[k] = typeof v === 'string' ? FIXED_TEST_PASSWORD_HASH : null;
        continue;
      }
      if (SECRET_KEY_RE.test(k)) {
        out[k] = Array.isArray(v) ? [] : null;
        continue;
      }
      out[k] = scrubNode(v, k);
    }
    return out;
  }

  function sanitiseUser(raw) {
    const doc = { ...raw };
    const idSeed = doc._id != null ? String(doc._id) : '';
    doc.username = fakeUsername(doc.username ?? idSeed, 'user');
    doc.email = fakeEmail(doc.email ?? idSeed, 'user');
    doc.password = FIXED_TEST_PASSWORD_HASH;

    if (typeof doc.phone === 'string' && doc.phone.length > 0) {
      doc.phone = fakePhone(doc.phone);
    } else if (doc.phone !== undefined) {
      doc.phone = null;
    }

    for (const nameKey of ['firstName', 'lastName', 'fullName', 'name', 'displayName']) {
      if (typeof doc[nameKey] === 'string' && doc[nameKey]) {
        doc[nameKey] = `User_${detHex(nameKey, doc[nameKey], 8)}`;
      }
    }
    for (const idKey of ['nationalId', 'tcNo', 'taxId', 'iban']) {
      if (doc[idKey] !== undefined) doc[idKey] = null;
    }
    for (const addrKey of ['address', 'street', 'city', 'postalCode']) {
      if (doc[addrKey] !== undefined && doc[addrKey] !== null) {
        doc[addrKey] = typeof doc[addrKey] === 'string' ? `Example_${detHex(addrKey, doc[addrKey], 6)}` : null;
      }
    }

    if (doc.dateOfBirth != null) doc.dateOfBirth = fakeBirthDate(doc.dateOfBirth);
    if (doc.birthDate != null) doc.birthDate = fakeBirthDate(doc.birthDate);

    doc.lastLoginIp = null;
    if ('registrationIp' in doc) doc.registrationIp = null;
    if ('ip' in doc) doc.ip = null;

    for (const devKey of ['deviceId', 'fingerprint', 'deviceFingerprint']) {
      if (typeof doc[devKey] === 'string' && doc[devKey]) {
        doc[devKey] = `dev_${detHex(devKey, doc[devKey], 12)}`;
      }
    }
    if (Array.isArray(doc.deviceIds)) {
      doc.deviceIds = doc.deviceIds.map((d) => `dev_${detHex('deviceId', d, 12)}`);
    }

    // Sparse/partial unique OAuth & wallet fields: preserve presence vs absence.
    if (typeof doc.googleId === 'string' && doc.googleId) {
      doc.googleId = `gid_${detHex('googleId', doc.googleId, 16)}`;
    } else {
      delete doc.googleId;
    }
    if (typeof doc.googleEmail === 'string' && doc.googleEmail) {
      doc.googleEmail = fakeEmail(doc.googleEmail, 'guser');
    } else if ('googleEmail' in doc) {
      delete doc.googleEmail;
    }
    if (typeof doc.googleName === 'string' && doc.googleName) {
      doc.googleName = `Google_${detHex('googleName', doc.googleName, 8)}`;
    } else if ('googleName' in doc) {
      delete doc.googleName;
    }
    if ('googlePicture' in doc) delete doc.googlePicture;

    if (typeof doc.telegramId === 'string' && doc.telegramId) {
      doc.telegramId = `tg_${detHex('telegramId', doc.telegramId, 16)}`;
    } else {
      delete doc.telegramId;
    }
    if (typeof doc.telegramUsername === 'string' && doc.telegramUsername) {
      doc.telegramUsername = `tguser_${detHex('tguser', doc.telegramUsername, 10)}`;
    } else if ('telegramUsername' in doc) {
      delete doc.telegramUsername;
    }
    for (const tgKey of ['telegramFirstName', 'telegramLastName']) {
      if (typeof doc[tgKey] === 'string' && doc[tgKey]) {
        doc[tgKey] = `Tg_${detHex(tgKey, doc[tgKey], 6)}`;
      } else if (tgKey in doc) {
        delete doc[tgKey];
      }
    }
    if ('telegramPhoto' in doc) delete doc.telegramPhoto;

    if (typeof doc.walletAddress === 'string' && doc.walletAddress) {
      doc.walletAddress = fakeWallet(doc.walletAddress, 'cafe');
    } else {
      delete doc.walletAddress;
    }

    if (typeof doc.palaceUserCode === 'string' && doc.palaceUserCode) {
      doc.palaceUserCode = `puc_${detHex('puc', doc.palaceUserCode, 12)}`;
    }
    if (typeof doc.sumsubApplicantId === 'string' && doc.sumsubApplicantId) {
      doc.sumsubApplicantId = `sumsub_${detHex('sumsub', doc.sumsubApplicantId, 12)}`;
    }

    doc.twoFactorEnabled = false;
    doc.twoFactorSecret = null;
    doc.twoFactorBackupCodes = null;
    doc.twoFactorVerifiedAt = null;
    doc.emailVerificationToken = null;
    doc.emailVerificationExpires = null;
    doc.passwordResetToken = null;
    doc.passwordResetExpires = null;
    if ('kycRejectionReason' in doc) doc.kycRejectionReason = '';
    if ('restrictionReason' in doc) doc.restrictionReason = '';
    if (doc.responsibleLimits && typeof doc.responsibleLimits === 'object') {
      doc.responsibleLimits = { ...doc.responsibleLimits, coolOffReason: '' };
    }
    if (doc.botProfile && typeof doc.botProfile === 'object') {
      doc.botProfile = { ...doc.botProfile, notes: '' };
    }

    return scrubNode(doc);
  }

  function sanitiseStaffAccount(raw) {
    const doc = { ...raw };
    const idSeed = doc._id != null ? String(doc._id) : '';
    doc.email = fakeEmail(doc.email ?? idSeed, 'staff');
    doc.username = fakeUsername(doc.username ?? idSeed, 'staff');
    doc.password = FIXED_TEST_PASSWORD_HASH;
    doc.twoFactor = { enabled: false, secretEnc: null, backupCodesHash: [] };
    doc.lastLoginIp = null;
    return scrubNode(doc);
  }

  function sanitiseSetting(raw) {
    const doc = { ...raw };
    const keyName = String(doc.key ?? '');
    if (SETTING_SECRET_KEY_RE.test(keyName)) {
      doc.value = '';
      return scrubNode(doc);
    }
    if (typeof doc.value === 'string' && doc.value.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(doc.value);
        doc.value = JSON.stringify(scrubNode(parsed));
        return scrubNode(doc);
      } catch {
        // Fall through to plain-string scrubbing.
      }
    }
    if (typeof doc.value === 'string') {
      doc.value = scrubFreeString(doc.value, keyName);
    }
    return scrubNode(doc);
  }

  function sanitiseOperatorOrIntegration(raw) {
    const doc = { ...raw };
    for (const k of Object.keys(doc)) {
      if (
        /(?:secret|token|apikey|api_key|private|webhook|hmac|credential|password|kms|dsn|merchant|signing)/i.test(k)
      ) {
        doc[k] = Array.isArray(doc[k]) ? [] : null;
      } else if (/url|endpoint|callback/i.test(k) && typeof doc[k] === 'string' && doc[k]) {
        doc[k] = `https://${fakeHost(doc[k])}/callback`;
      }
    }
    return scrubNode(doc);
  }

  function sanitiseTicket(raw) {
    const doc = { ...raw, subject: '[redacted ticket subject]' };
    if (Array.isArray(doc.messages)) {
      doc.messages = doc.messages.map((m) => ({
        ...m,
        text: '[redacted ticket message]',
      }));
    }
    return scrubNode(doc);
  }

  function sanitiseChatMessage(raw) {
    const doc = { ...raw, message: '[redacted chat message]' };
    if ('originalMessage' in doc && doc.originalMessage != null) {
      doc.originalMessage = '[redacted chat message]';
    }
    if ('deleteReason' in doc && doc.deleteReason != null) {
      doc.deleteReason = '';
    }
    return scrubNode(doc);
  }

  function sanitiseCryptoDeposit(raw) {
    const doc = { ...raw };
    if (typeof doc.txHash === 'string') {
      doc.txHash = `tx_sanitised_${detHex('txHash', doc.txHash, 32)}`;
    }
    if (typeof doc.toAddress === 'string') {
      doc.toAddress = fakeWallet(doc.toAddress, 'dead');
    }
    if (typeof doc.fromAddress === 'string' && doc.fromAddress) {
      doc.fromAddress = fakeWallet(doc.fromAddress, 'dead');
    }
    return scrubNode(doc);
  }

  function sanitiseBrand(raw) {
    const doc = { ...raw };
    if (Array.isArray(doc.domains)) {
      doc.domains = doc.domains.map((d) => ({
        ...d,
        domain: fakeHost(d?.domain ?? ''),
      }));
    }
    if (doc.contact && typeof doc.contact === 'object') {
      doc.contact = {
        email: doc.contact.email ? fakeEmail(doc.contact.email, 'brand') : null,
        phone: null,
        address: doc.contact.address ? 'Redacted Brand Address' : null,
      };
    }
    return scrubNode(doc);
  }

  function sanitiseDomain(raw) {
    const doc = { ...raw };
    if (typeof doc.host === 'string' && doc.host) {
      doc.host = fakeHost(doc.host);
    }
    return scrubNode(doc);
  }

  function sanitiseTenant(raw) {
    const doc = { ...raw };
    if (doc.legalEntity && typeof doc.legalEntity === 'object') {
      doc.legalEntity = {
        name: doc.legalEntity.name ? `Entity_${detHex('entity', doc.legalEntity.name, 8)}` : null,
        registrationNo: doc.legalEntity.registrationNo
          ? `REG-${detHex('reg', doc.legalEntity.registrationNo, 8)}`
          : null,
        address: doc.legalEntity.address ? 'Redacted Legal Address' : null,
      };
    }
    return scrubNode(doc);
  }

  function sanitiseSmsSender(raw) {
    const doc = { ...raw };
    if (typeof doc.senderNumber === 'string' && doc.senderNumber) {
      doc.senderNumber = fakePhone(doc.senderNumber);
    }
    doc.messagingServiceSid = null;
    doc.registrationId = null;
    doc.trialVerifiedNumbers = [];
    doc.notes = '';
    return scrubNode(doc);
  }

  function sanitiseLogLike(raw) {
    const doc = { ...raw };
    if (typeof doc.username === 'string' && doc.username) doc.username = fakeUsername(doc.username);
    if (typeof doc.actorUsername === 'string' && doc.actorUsername) {
      doc.actorUsername = fakeUsername(doc.actorUsername);
    }
    if (typeof doc.email === 'string' && doc.email) doc.email = fakeEmail(doc.email);
    if (typeof doc.to === 'string' && doc.to) doc.to = fakeEmail(doc.to);
    if (typeof doc.phone === 'string' && doc.phone) doc.phone = fakePhone(doc.phone);
    if ('userAgent' in doc && doc.userAgent != null) doc.userAgent = 'RedactedAgent/1.0';
    if ('providerSid' in doc) doc.providerSid = null;
    for (const textKey of ['body', 'subject', 'summary', 'note', 'adminNote', 'reason', 'declineReason', 'error', 'errorMessage', 'resolutionNote']) {
      if (typeof doc[textKey] === 'string' && doc[textKey]) {
        doc[textKey] = '[redacted]';
      }
    }
    if (typeof doc.redirectUrl === 'string' && doc.redirectUrl) {
      doc.redirectUrl = 'https://psp.example.com/redacted';
    }
    if (typeof doc.palaceUserCode === 'string' && doc.palaceUserCode) {
      doc.palaceUserCode = `puc_${detHex('puc', doc.palaceUserCode, 12)}`;
    }
    return scrubNode(doc);
  }

  function sanitiseCasinoRound(raw) {
    const doc = { ...raw };
    if (typeof doc.palaceUserCode === 'string' && doc.palaceUserCode) {
      doc.palaceUserCode = `puc_${detHex('puc', doc.palaceUserCode, 12)}`;
    }
    if (typeof doc.note === 'string' && doc.note && doc.note !== 'bet_cancel' && !doc.note.startsWith('bonus_call:')) {
      doc.note = '[redacted]';
    }
    return scrubNode(doc);
  }

  function sanitiseCollections(collections) {
    const out = {};
    for (const [collName, spec] of Object.entries(collections)) {
      const lower = collName.toLowerCase();
      const options = spec?.options ?? {};
      const indexes = spec?.indexes ?? [];
      const docs = spec?.documents ?? [];

      if (DROPPED_DOC_COLLECTIONS.has(lower)) {
        out[collName] = { options, indexes, documents: [] };
        continue;
      }

      let mapper = (d) => scrubNode(d);
      if (lower === 'users') mapper = sanitiseUser;
      else if (lower === 'staffaccounts') mapper = sanitiseStaffAccount;
      else if (lower === 'settings') mapper = sanitiseSetting;
      else if (
        lower === 'operators' ||
        lower === 'integrations' ||
        lower === 'providers' ||
        lower === 'pspconfigs' ||
        lower === 'paymentgateways'
      ) {
        mapper = sanitiseOperatorOrIntegration;
      } else if (lower === 'tickets') mapper = sanitiseTicket;
      else if (lower === 'chatmessages') mapper = sanitiseChatMessage;
      else if (lower === 'cryptodeposits') mapper = sanitiseCryptoDeposit;
      else if (lower === 'brands') mapper = sanitiseBrand;
      else if (lower === 'domains') mapper = sanitiseDomain;
      else if (lower === 'tenants') mapper = sanitiseTenant;
      else if (lower === 'smssenders') mapper = sanitiseSmsSender;
      else if (lower === 'casinorounds') mapper = sanitiseCasinoRound;
      else if (
        lower === 'loginattempts' ||
        lower === 'auditlogs' ||
        lower === 'adminactions' ||
        lower === 'smslogs' ||
        lower === 'systemmaillogs' ||
        lower === 'activityevents' ||
        lower === 'slikairpayments' ||
        lower === 'slikairpayouts' ||
        lower === 'bankdepositrequests' ||
        lower === 'transactions' ||
        lower === 'transactions_dedupe_archive' ||
        lower === 'casinosessions'
      ) {
        mapper = sanitiseLogLike;
      }

      out[collName] = {
        options,
        indexes,
        documents: docs.map((d) => mapper(d)),
      };
    }
    return out;
  }

  return { sanitiseCollections };
}

/**
 * Copy `sourceUri` into a sanitised archive at `outArchive`, scanning the staged
 * archive first and refusing to write `outArchive` if `scan` reports any finding.
 *
 * @param {string} sourceUri
 * @param {string} outArchive
 * @param {{
 *   backend?: 'auto'|'cli'|'driver',
 *   salt?: Buffer|string,
 *   env?: Record<string, string|undefined>,
 *   scanFn?: (archivePath: string) => Promise<{ clean: boolean, findings: object[] }>
 * }} [options]
 */
export async function sanitiseDatabase(
  sourceUri,
  outArchive,
  { backend = 'auto', salt, env = process.env, scanFn = scanArchive } = {},
) {
  if (!sourceUri) throw new Error('sanitiseDatabase requires a sourceUri');
  if (!outArchive) throw new Error('sanitiseDatabase requires an outArchive path');
  sourceUri = await resolveSafeTestUri(sourceUri, env);

  const resolvedOut = path.resolve(outArchive);
  const stagingPath = `${resolvedOut}.staging-${process.pid}-${Date.now()}`;
  const snapshot = await readDatabaseCollections(sourceUri, { env });
  const { sanitiseCollections } = createSanitiser(salt !== undefined ? { salt } : {});
  const sanitised = sanitiseCollections(snapshot.collections);

  const useCli = backend === 'cli' || (backend === 'auto' && hasMongoDump() && !resolvedOut.endsWith('.json'));

  try {
    if (useCli) {
      const stageDbName = `${dbNameOf(sourceUri).slice(0, 36)}_san_test_${process.pid}_${Date.now().toString(36)}`;
      let stageUri = withDbName(sourceUri, stageDbName);
      stageUri = await resolveSafeTestUri(stageUri, env);
      try {
        await writeCollectionsToDatabase(stageUri, sanitised, { env });
        await dumpDatabase(stageUri, stagingPath, { backend: 'cli', env });
      } finally {
        const cleanupClient = new MongoClient(stageUri);
        await cleanupClient.connect();
        try {
          await cleanupClient.db(stageDbName).dropDatabase();
        } finally {
          await cleanupClient.close();
        }
      }
    } else {
      writeDriverArchive(stagingPath, { dbName: snapshot.dbName, collections: sanitised });
    }

    const scanReport = await scanFn(stagingPath);
    if (!scanReport?.clean) {
      rmSync(stagingPath, { force: true });
      throw new SanitiseVerificationError(scanReport?.findings ?? [{ category: 'unknown', location: resolvedOut, detail: 'scan failed' }]);
    }

    mkdirSync(path.dirname(resolvedOut), { recursive: true });
    renameSync(stagingPath, resolvedOut);

    return {
      archive: resolvedOut,
      backend: useCli ? 'cli' : 'driver',
      collections: Object.keys(sanitised).length,
      documents: Object.values(sanitised).reduce((acc, c) => acc + c.documents.length, 0),
      scan: scanReport,
    };
  } catch (err) {
    rmSync(stagingPath, { force: true });
    throw err;
  }
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--driver' && a !== '--cli');
  const backend = process.argv.includes('--driver')
    ? 'driver'
    : process.argv.includes('--cli')
      ? 'cli'
      : 'auto';
  const [sourceUri, outArchive] = args;
  if (!sourceUri || !outArchive) {
    console.error('Usage: node scripts/upgrade-harness/sanitise.mjs <sourceUri> <outArchive> [--driver|--cli]');
    process.exit(2);
  }
  try {
    const res = await sanitiseDatabase(sourceUri, outArchive, { backend });
    console.log(
      `[upgrade-harness] sanitised ${res.collections} collection(s), ${res.documents} document(s) -> ${res.archive} (${res.backend}, scan CLEAN)`,
    );
  } catch (err) {
    console.error(`[upgrade-harness] sanitise failed: ${err?.message || err}`);
    if (Array.isArray(err?.findings)) {
      for (const f of err.findings.slice(0, 20)) {
        console.error(`  - [${f.category}] ${f.location}: ${f.detail}`);
      }
    }
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
