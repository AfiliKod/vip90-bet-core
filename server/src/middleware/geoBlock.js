/**
 * Geo-block middleware (compliance/geo/guard.js) bound to the request's tenant policy and the platform's
 * country-header setting.
 *
 *   router.post('/register', ..., geoBlock('register'), ...);
 *   router.post('/deposits', requireAuth, geoBlock('deposit'), ...);
 *
 * Gated actions: `register`, `deposit`, `play`, `bet`. Exempt actions (`login`, `withdraw`, `close`,
 * `dispute`, `exit`) pass through without a check. Product modules reach it through their CORE bridge.
 */
import { createGeoGuard } from '../compliance/geo/guard.js';

let guard = null;

/** The process-wide guard. */
export function getGeoGuard() {
  guard ??= createGeoGuard();
  return guard;
}

/** Tests: replace (or with no argument drop) the process-wide guard. */
export function setGeoGuardForTests(next = null) { guard = next; }

/** Middleware for one action. */
export function geoBlock(action) {
  // Validates the action now (wiring time), evaluates per request.
  getGeoGuard().middleware(action);
  return (req, res, next) => getGeoGuard().middleware(action)(req, res, next);
}

/** Whether this request may create a new account (`register`). */
export function geoRegistrationAllowed(req) {
  return getGeoGuard().registrationAllowed(req);
}
