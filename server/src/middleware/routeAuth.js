/**
 * Authentication for chosen routes of a router mounted elsewhere (a product module's or provider's
 * router that CORE mounts, such as a game launch), so that CORE layers in front of that router (the
 * 18+ gate, the in-house session ceiling, the geo-block) see `req.user` on those routes.
 *
 * The mounted routers authenticate inside, per route; a CORE layer that runs before them would
 * otherwise see an anonymous request and skip (the 18+ gate did exactly that on every launch until
 * this layer existed).
 *
 *   app.use('/api/inhouse-provider', authenticateRoutes({ paths: ['/launch'], authenticate: requireAuth }), ...);
 *
 * Matches `method` + one of `paths` (relative to the mount point, case-insensitive like Express
 * routing, trailing slash ignored). On a match `authenticate` runs; its error (401) ends the request,
 * so an unauthenticated launch still answers 401, never a later layer's 403. Every other request
 * passes untouched (the provider's signed callback, closing a game, public catalogue routes).
 *
 * A request this layer (or another `authenticateOnce` wrapper) has already authenticated is not
 * authenticated again: the CORE chain authenticates once per request. `requireAuth` itself has no
 * side effect besides setting `req.user` and a 30 s cached token-version read, so the mounted
 * router's own `requireAuth` running a second time is harmless.
 */

const AUTHENTICATED = Symbol('routeAuth.authenticated');

const normalisePath = (p) => (String(p || '').replace(/\/+$/, '') || '/').toLowerCase();

/** Whether a CORE route-auth layer has already authenticated this request. */
export function isRouteAuthenticated(req) {
  return req?.[AUTHENTICATED] === true;
}

/**
 * Wrap `authenticate` so it runs at most once per request: a request already authenticated by a
 * wrapper goes straight on. The marker is set only after `authenticate` succeeded, so a `req.user`
 * planted by anything else is not trusted.
 */
export function authenticateOnce(authenticate) {
  if (typeof authenticate !== 'function') throw new Error('authenticateOnce: authenticate is required');
  return function authenticateOnceMw(req, res, next) {
    if (isRouteAuthenticated(req)) return next();
    return authenticate(req, res, (err) => {
      if (err) return next(err);
      req[AUTHENTICATED] = true;
      return next();
    });
  };
}

/** Whether `req` is one of `method` + `paths` (paths relative to the mount point). */
export function routeMatcher({ method = 'POST', paths } = {}) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('routeMatcher: paths are required');
  const wanted = new Set(paths.map(normalisePath));
  return (req) => req.method === method && wanted.has(normalisePath(req.path));
}

/**
 * @param {{ method?: string, paths: string[], authenticate: Function }} opts
 */
export function authenticateRoutes({ method = 'POST', paths, authenticate } = {}) {
  const matches = routeMatcher({ method, paths });
  const once = authenticateOnce(authenticate);
  return function authenticateRoute(req, res, next) {
    if (!matches(req)) return next();
    return once(req, res, next);
  };
}
