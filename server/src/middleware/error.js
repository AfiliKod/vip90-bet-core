// URLs in an error message can carry credentials (an RPC endpoint with its key in the path or query, a
// user:pass@host): the log keeps only the origin.
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>]+/gi;
export function redactUrls(text) {
  return String(text).replace(URL_RE, (raw) => {
    try { const u = new URL(raw); return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}/…`; } catch { return '<url>'; }
  });
}

export function errorHandler(err, req, res, next) {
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
