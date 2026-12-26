/**
 * Maps any thrown value (axios error, AbortError, plain Error) to a small,
 * safe description the UI can render. Never exposes server messages, stack
 * traces or request details: only a `kind`, the server's machine `code` when
 * it sent one, and the HTTP status.
 *
 * kinds: cancelled | network | unauthorized | forbidden | notFound |
 *        moduleUnavailable | rateLimited | validation | server | unknown
 */
export function normalizeApiError(err) {
  if (!err) return { kind: 'unknown', code: null, status: null };
  if (err.name === 'AbortError' || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
    return { kind: 'cancelled', code: null, status: null };
  }
  const status = err.response?.status ?? null;
  const data = err.response?.data;
  const rawCode = (data && typeof data === 'object')
    ? (typeof data.error === 'string' ? data.error : data.error?.code ?? data.code ?? null)
    : null;
  const code = typeof rawCode === 'string' && /^[A-Z0-9_]{2,64}$/.test(rawCode) ? rawCode : null;

  if (!err.response) {
    return { kind: err.request || err.code === 'ERR_NETWORK' ? 'network' : 'unknown', code: null, status: null };
  }
  if (status === 401) return { kind: 'unauthorized', code, status };
  if (status === 403) {
    if (code === 'PAYMENTS_LOCKED_HOMOLOGATION') return { kind: 'moduleUnavailable', code, status };
    return { kind: 'forbidden', code, status };
  }
  if (status === 404) return { kind: 'notFound', code, status };
  if (status === 503 && (code === 'MODULE_DISABLED' || code === 'MODULE_NOT_INSTALLED')) {
    return { kind: 'moduleUnavailable', code, status };
  }
  if (status === 429) return { kind: 'rateLimited', code, status };
  if (status === 400 || status === 422) return { kind: 'validation', code, status };
  if (status >= 500) return { kind: 'server', code, status };
  return { kind: 'unknown', code, status };
}

/** i18n key for the user-facing message of a normalized error. */
export function errorMessageKey(normalized) {
  const kind = normalized?.kind || 'unknown';
  return `ux.error.${kind}`;
}
