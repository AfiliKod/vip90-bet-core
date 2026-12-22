/**
 * The HTTP call every vendor adapter makes: global `fetch` (Node ≥ 22), a hard timeout, JSON in and out.
 * Any failure — network error, timeout, non-2xx status, a body that is not JSON — throws a
 * `ScreeningProviderError`; the screening service turns it into a refusal (fail closed).
 *
 * Nothing secret is put in an error message: the URL is logged without its query, never the headers.
 */

export class ScreeningProviderError extends Error {
  /**
   * @param {string} message
   * @param {{ provider: string, status?: number, cause?: unknown, kind?: 'timeout'|'network'|'http'|'parse'|'shape' }} info
   */
  constructor(message, { provider, status, cause, kind = 'network' } = {}) {
    super(message);
    this.name = 'ScreeningProviderError';
    this.provider = provider;
    this.status = status;
    this.kind = kind;
    if (cause) this.cause = cause;
  }
}

const safeUrl = (url) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '<invalid url>';
  }
};

/**
 * @param {object} req
 * @param {string} req.provider — for error messages
 * @param {typeof fetch} req.fetch
 * @param {string} req.url
 * @param {string} [req.method]
 * @param {Record<string, string>} [req.headers]
 * @param {unknown} [req.body] — JSON-encoded when given (pass a string to send it as is)
 * @param {number} req.timeoutMs
 * @param {number[]} [req.okStatuses] — non-2xx statuses that still carry a usable body (e.g. 404)
 * @returns {Promise<{ status: number, body: any }>}
 */
export async function requestJson({ provider, fetch: fetchImpl, url, method = 'GET', headers = {}, body, timeoutMs, okStatuses = [] }) {
  if (typeof fetchImpl !== 'function') throw new ScreeningProviderError('no fetch implementation', { provider });
  // One deadline for the whole exchange (connect, status and body). A plain timer rather than
  // AbortSignal.timeout(): that one is unref'd and would not fire in an otherwise idle process.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), timeoutMs);
  try {
    return await exchange({ provider, fetchImpl, url, method, headers, body, timeoutMs, okStatuses, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function exchange({ provider, fetchImpl, url, method, headers, body, timeoutMs, okStatuses, signal }) {
  const init = {
    method,
    headers: { Accept: 'application/json', ...headers },
    signal,
  };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetchImpl(url, init);
  } catch (e) {
    const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError' || signal.aborted;
    throw new ScreeningProviderError(`${provider}: ${timeout ? `no answer within ${timeoutMs} ms` : 'request failed'} (${method} ${safeUrl(url)})`,
      { provider, cause: e, kind: timeout ? 'timeout' : 'network' });
  }
  const ok = (res.status >= 200 && res.status < 300) || okStatuses.includes(res.status);
  if (!ok) {
    throw new ScreeningProviderError(`${provider}: HTTP ${res.status} (${method} ${safeUrl(url)})`, { provider, status: res.status, kind: 'http' });
  }
  let text;
  try {
    text = await res.text();
  } catch (e) {
    if (signal.aborted) throw new ScreeningProviderError(`${provider}: no answer within ${timeoutMs} ms`, { provider, cause: e, kind: 'timeout' });
    throw new ScreeningProviderError(`${provider}: the answer could not be read`, { provider, status: res.status, cause: e, kind: 'network' });
  }
  if (!text) return { status: res.status, body: null };
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch (e) {
    throw new ScreeningProviderError(`${provider}: the answer is not JSON`, { provider, status: res.status, cause: e, kind: 'parse' });
  }
}

/** Throws a `shape` error: the vendor answered, but not in the shape the adapter was written for. */
export function badShape(provider, what) {
  return new ScreeningProviderError(`${provider}: unexpected answer (${what})`, { provider, kind: 'shape' });
}
