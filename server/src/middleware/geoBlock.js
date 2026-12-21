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

const normalisePath = (p) => (String(p || '').replace(/\/+$/, '') || '/').toLowerCase();

/**
 * Geo-block for chosen routes of a router mounted elsewhere (a product module's or provider's router
 * that CORE mounts, such as a game launch): matches `method` + one of `paths` (relative to the mount
 * point, case-insensitive like Express routing, trailing slash ignored), runs `authenticate` first when
 * given (so an unauthenticated request still gets the router's 401 and the decision log has the
 * account), then the geo-block for `action`. Every other request passes untouched.
 *
 *   app.use('/api/inhouse-provider', geoBlockRoutes('play', { paths: ['/launch'], authenticate: requireAuth }), router);
 *
 * @param {string} action
 * @param {{ method?: string, paths: string[], authenticate?: Function }} opts
 */
export function geoBlockRoutes(action, { method = 'POST', paths, authenticate = null } = {}) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('geoBlockRoutes: paths are required');
  const wanted = new Set(paths.map(normalisePath));
  const gate = geoBlock(action);
  return function geoBlockRoute(req, res, next) {
    if (req.method !== method || !wanted.has(normalisePath(req.path))) return next();
    if (!authenticate) return gate(req, res, next);
    return authenticate(req, res, (err) => (err ? next(err) : gate(req, res, next)));
  };
}

/**
 * Player game launches CORE mounts (mount point → launch paths inside the mounted router), geo-blocked
 * as `play`: the casino aggregator (igames) launch and the in-house provider launch, which is where an
 * in-house provider session starts (the provider's session needs the launch token issued only there).
 */
export const GAME_LAUNCH_ROUTES = Object.freeze({
  '/api/igames': Object.freeze(['/game/launch']),
  '/api/inhouse-provider': Object.freeze(['/launch']),
});
