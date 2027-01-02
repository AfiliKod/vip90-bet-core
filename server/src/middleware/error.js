// URLs in an error message can carry credentials (an RPC endpoint with its key in the path or query, a
// user:pass@host): the log keeps only the origin.
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>]+/gi;
export function redactUrls(text) {
  return String(text).replace(URL_RE, (raw) => {
    try { const u = new URL(raw); return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}/…`; } catch { return '<url>'; }
  });
}

/**
 * The client closed the request before its body was read (a cancelled fetch, a page reload or navigation at
 * page load, a proxy passing the browser's cancel on). Every body parser runs after async layers (tenant host,
 * product mode, rate limits): when the socket closes during one of them, the request stream is already destroyed
 * when the parser starts and raw-body reports `stream.not.readable` with status 500, as if the body had been read
 * twice. That is the client's event, not a server failure: it is answered (to nobody) as 400 `REQUEST_ABORTED` and
 * not logged. A `stream.not.readable` on a live request (a real second read) stays a logged 500.
 */
export function isClientAbortedBody(err, req) {
  if (err?.type !== 'stream.not.readable' && err?.type !== 'request.aborted') return false;
  return Boolean(req?.destroyed || req?.readableAborted || req?.aborted || req?.socket?.destroyed);
}

export function errorHandler(err, req, res, next) {
  if (isClientAbortedBody(err, req)) {
    if (!res.headersSent && !res.destroyed) res.status(400).json({ error: { code: 'REQUEST_ABORTED', message: 'Request aborted by the client' } });
    return;
  }
  const status = err.status || 500;
  // A 5xx message comes from code that did not expect to talk to a client (an RPC library error carries the
  // endpoint URL, key included): the client gets it with URLs reduced to their origin, as the log does.
  const message = err.message || 'Sunucu hatası';
  const body = { code: err.code || 'SERVER_ERROR', message: status >= 500 ? redactUrls(message) : message };
  if (err.details) body.details = err.details;
  // A 5xx is the server's own failure: without this line it reached only the client (soak staging 2026-12-13:
  // an NC session open answered SERVER_ERROR and nothing in the log said why). 4xx stay quiet (client errors).
  if (status >= 500) {
    const where = `${req?.method ?? '?'} ${String(req?.originalUrl ?? req?.url ?? '?').split('?')[0]}`;
    console.error(`[error] ${status} ${body.code} ${where}: ${redactUrls(err.message || '')}${err.stack ? `\n${redactUrls(err.stack.split('\n').slice(1, 6).join('\n'))}` : ''}`);
  }
  res.status(status).json({ error: body });
}

export function notFound(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Kaynak bulunamadı' } });
}

export function createError(status, code, message, details) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  if (details) e.details = details;
  return e;
}
