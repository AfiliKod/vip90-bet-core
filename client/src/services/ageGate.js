import { create } from 'zustand';

/**
 * One-click 18+ confirmation for game launches (one handler for every launch).
 *
 * The server refuses a game launch of a player without an 18+ consent record with
 * `403 { error: { code: 'AGE_CONFIRMATION_REQUIRED' } }` (server/src/middleware/ageGate.js; it guards the casino
 * aggregator launch, the in-house launch and the NC launch). The platform API client (services/api.js) installs
 * `createAgeGateInterceptor`: on that answer it asks the player through `AgeGateHost` (the existing
 * `AgeGateScreen`, which posts `POST /auth/age-confirm`), and on success retries the refused request ONCE. A
 * dismissed prompt rejects with the original error, and a retried request that is refused again is not asked
 * about a second time (no loop). A refusal of the confirmation itself (422, e.g. a date of birth under the
 * minimum age) is shown on the screen and retries nothing. Module clients reach this through the same `api`
 * (NC: its coreBridge), so no launcher carries its own copy.
 */
export const AGE_CONFIRMATION_REQUIRED = 'AGE_CONFIRMATION_REQUIRED';

/** True when an axios error is the server's 18+ gate refusal. */
export function isAgeConfirmationRequired(err) {
  const res = err?.response;
  if (!res || res.status !== 403) return false;
  const body = res.data;
  // `{ error: { code } }` is the server's shape; a bare `{ code }` is tolerated for older stubs.
  return body?.error?.code === AGE_CONFIRMATION_REQUIRED || body?.code === AGE_CONFIRMATION_REQUIRED;
}

/** The pending prompt (`request`) shown by AgeGateHost; `settle(true|false)` answers it. */
export const useAgeGateStore = create((set, get) => ({
  request: null,
  settle(confirmed) {
    const { request } = get();
    if (!request) return;
    set({ request: null });
    request.resolve(Boolean(confirmed));
  },
}));

let seq = 0;

/**
 * Ask the player for the 18+ confirmation. Resolves `true` once it is recorded, `false` when the prompt is
 * dismissed. Concurrent refusals share one prompt.
 */
export function requestAgeConfirmation({ gameName } = {}) {
  const pending = useAgeGateStore.getState().request;
  if (pending) return pending.promise;
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  useAgeGateStore.setState({ request: { id: ++seq, gameName: gameName || null, promise, resolve } });
  return promise;
}

/**
 * The rejected-response handler of an axios instance. `retry(config)` re-sends the request through the same
 * instance; `request` asks the player (injectable for tests). A request opts out with `ageGate: false`.
 */
export function createAgeGateInterceptor({ retry, request = requestAgeConfirmation } = {}) {
  if (typeof retry !== 'function') throw new TypeError('retry is required');
  return async function onAgeGateRefusal(err) {
    const config = err?.config;
    if (!isAgeConfirmationRequired(err) || !config || config.ageGate === false || config._ageConfirmRetry) {
      throw err;
    }
    // Marked before asking: this request is asked about once, whatever the answer (a dismissed prompt that
    // travels back through an outer interceptor chain, e.g. the 401 refresh-and-retry, is not asked again).
    config._ageConfirmRetry = true;
    const confirmed = await request({ gameName: config.ageGateGameName });
    if (!confirmed) throw err;
    return retry(config);
  };
}
