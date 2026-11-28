/**
 * Shared constants for the upgrade harness, sanitiser and scanner.
 */

/** Plaintext password corresponding to FIXED_TEST_PASSWORD_HASH (for test logins). */
export const FIXED_TEST_PASSWORD = 'TestUpgrade!Pass2026';

/**
 * Single fixed bcrypt hash stamped onto every sanitised account.
 * `scan.mjs` rejects any bcrypt/argon2 hash other than this exact string.
 */
export const FIXED_TEST_PASSWORD_HASH =
  '$2a$10$Zl4dO5udk1escDAz1BUP3.v8Mk5QuV4kFhsN37.iTzYDkTnC.GDg.';

/** Magic bytes at the start of a `mongodump --archive` stream. */
export const MONGODUMP_ARCHIVE_MAGIC = Buffer.from('6de29981', 'hex');

/** Portable driver-fallback archive format identifier. */
export const DRIVER_ARCHIVE_FORMAT = 'vip90-upgrade-archive-v1';
