/** Open-redirect guard: only same-site absolute paths ("/x", never "//host"). */
export function safeRedirect(target, fallback = '/') {
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) return fallback;
  return target;
}

/** Client mirror of registerSchema.username (3–30, letters, digits, _). */
export function validateUsername(value) {
  const v = String(value ?? '');
  if (v.length < 3 || v.length > 30) return 'authx.rule.usernameLength';
  if (!/^[a-zA-Z0-9_]+$/.test(v)) return 'authx.rule.usernameChars';
  return null;
}

export function validateEmail(value) {
  const v = String(value ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 100 ? null : 'authx.rule.email';
}

/**
 * Server VALIDATION_ERROR details (zod flatten: { fieldErrors }) → field names
 * that failed. Messages are not shown verbatim (they are server-language
 * text); the form shows its own translated message per field.
 */
export function failedFields(errorBody) {
  const fe = errorBody?.error?.details?.fieldErrors;
  return fe && typeof fe === 'object' ? Object.keys(fe).filter(k => Array.isArray(fe[k]) && fe[k].length) : [];
}
