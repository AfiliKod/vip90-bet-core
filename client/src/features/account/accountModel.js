export const ACCOUNT_TABS = Object.freeze(['profile', 'preferences', 'security', 'wallet', 'privacy']);

/**
 * Client-side mirror of the server rule (validators/auth.js changePasswordSchema:
 * 8–128 chars, an uppercase letter, a digit) for early feedback. The server
 * stays authoritative. Returns an i18n key or null.
 */
export function validateNewPassword(pw) {
  const value = String(pw ?? '');
  if (value.length < 8) return 'account.security.rule.length';
  if (value.length > 128) return 'account.security.rule.length';
  if (!/[A-Z]/.test(value)) return 'account.security.rule.upper';
  if (!/[0-9]/.test(value)) return 'account.security.rule.digit';
  return null;
}
