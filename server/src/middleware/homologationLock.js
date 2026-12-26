/**
 * Homologation lock (local demo / staging without real money).
 *
 * With HOMOLOGATION_MODE=true the server refuses every route that could move
 * real money or start a real payment: player deposits and withdrawals, crypto
 * address derivation and withdrawal requests, the card gateway and its
 * webhooks. The lock is enforced here, on the server, so no client flag can
 * switch it off; it only ever removes capabilities and never relaxes a check.
 *
 * Staff balance corrections (PATCH /api/admin/users/:id/balance) stay
 * available: they are the audited, permission-checked contract a homologation
 * operator uses to set a fictitious demo balance.
 *
 * Read at startup, like the other env-driven switches: change the value and
 * restart the process.
 */

export const HOMOLOGATION_LOCK_CODE = 'PAYMENTS_LOCKED_HOMOLOGATION';

/** Routes refused while the lock is on. `prefix: true` matches sub-paths. */
export const HOMOLOGATION_LOCKED_ROUTES = Object.freeze([
  { method: 'POST', path: '/api/transactions/deposit' },
  { method: 'POST', path: '/api/transactions/withdraw' },
  { method: 'GET', path: '/api/crypto/deposit-address' },
  { method: 'POST', path: '/api/crypto/check-deposit' },
  { method: 'POST', path: '/api/crypto/withdraw-request' },
  { method: 'POST', path: '/api/slikair/deposit' },
  { method: 'POST', path: '/api/slikair/webhook', prefix: true },
]);

export function isHomologationMode(env = process.env) {
  return String(env.HOMOLOGATION_MODE ?? '').trim().toLowerCase() === 'true';
}

function normalizePath(path) {
  const p = String(path || '').split('?')[0].replace(/\/{2,}/g, '/');
  return p.length > 1 ? p.replace(/\/+$/, '').toLowerCase() : p;
}

export function isLockedRoute(method, path, routes = HOMOLOGATION_LOCKED_ROUTES) {
  const m = String(method || '').toUpperCase();
  const p = normalizePath(path);
  return routes.some(route => route.method === m && (
    p === route.path || (route.prefix === true && p.startsWith(`${route.path}/`))
  ));
}

/**
 * Express middleware. `enabled` defaults to the environment at creation time.
 * When disabled it is a no-op, so single-mode and multi-mode installs behave
 * exactly as before.
 */
export function createHomologationLock({ enabled = isHomologationMode() } = {}) {
  return function homologationLock(req, res, next) {
    if (!enabled) return next();
    if (!isLockedRoute(req.method, req.originalUrl || req.url)) return next();
    return res.status(403).json({
      error: {
        code: HOMOLOGATION_LOCK_CODE,
        message: 'Payments are disabled in this homologation environment. No real money is moved.',
      },
    });
  };
}

/** Public, non-sensitive description of the environment for the client banner. */
export function describeEnvironment(env = process.env) {
  const homologation = isHomologationMode(env);
  return {
    homologation,
    realMoney: !homologation ? null : false,
    paymentsLocked: homologation,
  };
}
