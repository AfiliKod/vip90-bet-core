/**
 * Signature check for the in-house provider's wallet callback, run in CORE before the layers that act
 * on a debit callback (the session ceiling and the per-round responsible-gaming limits).
 *
 * The callback route is public: the provider signs the raw body with the operator's wallet-callback
 * secret and the in-house router verifies that HMAC itself. CORE's debit layers sit in front of that
 * router, so before this layer they acted on any POST whose body said `type: 'debit'`: an unsigned
 * request naming another player's `externalPlayerId` could bump that player's session counters or
 * close their session.
 *
 * This layer runs the same verification (`verify`, built by app.js from the in-house package's own
 * verifier and Operator model) and marks the request when the signature is valid. It never answers:
 * an unsigned or badly signed callback goes on unmarked and the router refuses it (401
 * INVALID_SIGNATURE) as before. The debit layers act only on a marked request
 * (`isInhouseCallbackVerified`). The marker is a module-private symbol, so nothing in a request body
 * or header can set it.
 */

const VERIFIED = Symbol('inhouseCallback.verified');

// The callback routes of the in-house router (`/callback`, `/callback/:operatorKey`), matched like
// Express matches them: POST, case-insensitive, trailing slash ignored.
const CALLBACK_PATH = /^\/callback(?:\/([^/]+))?\/?$/i;

/** Whether this request is a wallet callback whose signature CORE has verified. */
export function isInhouseCallbackVerified(req) {
  return req?.[VERIFIED] === true;
}

function decodeKey(raw) {
  if (raw === undefined) return undefined;
  try { return decodeURIComponent(raw); } catch { return null; }
}

/**
 * @param {{ verify?: (req: object, ctx: { operatorKey?: string }) => boolean | Promise<boolean> }} opts
 *   `verify` checks the request's signature; without it (add-on not installed) no callback is marked.
 */
export function verifyInhouseCallback({ verify } = {}) {
  return async function inhouseCallbackSignature(req, res, next) {
    if (req.method !== 'POST' || typeof verify !== 'function') return next();
    const match = CALLBACK_PATH.exec(req.path || '');
    if (!match) return next();
    const operatorKey = decodeKey(match[1]);
    if (operatorKey === null) return next();
    try {
      if ((await verify(req, { operatorKey })) === true) req[VERIFIED] = true;
    } catch {
      // A verification that cannot run is an unverified callback: the debit layers leave it alone
      // and the router answers it.
    }
    return next();
  };
}

/**
 * The verifier app.js builds from the in-house package: the same operator lookup and HMAC check the
 * in-house router runs on its callback route (operator from the path, the router's default key when
 * the path names none).
 *
 * @param {{ verifySignature: Function, findOperator: (operatorKey: string) => Promise<object|null>, defaultOperatorKey: string }} deps
 */
export function createInhouseCallbackVerifier({ verifySignature, findOperator, defaultOperatorKey }) {
  if (typeof verifySignature !== 'function' || typeof findOperator !== 'function' || !defaultOperatorKey) {
    throw new Error('createInhouseCallbackVerifier: verifySignature, findOperator and defaultOperatorKey are required');
  }
  return async function verifyInhouseCallbackSignature(req, { operatorKey } = {}) {
    const operator = await findOperator(operatorKey || defaultOperatorKey);
    if (!operator) return false;
    return verifySignature(
      operator.walletCallbackSecret,
      req.rawBody,
      req.headers?.['x-signature'],
      req.headers?.['x-timestamp'],
    ) === true;
  };
}
