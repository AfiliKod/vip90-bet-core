/**
 * The geo-block (CORE): per request, the effective compliance policy of the request's tenant says
 * whether and what to block (`rules.geoBlock` + `rules.blockedCountries`, platform → jurisdiction →
 * operator, strictest wins); the platform setting (./trust.js) says whether the country header is
 * believed.
 *
 *   enforce  a refused request gets `403 GEO_BLOCKED` (platform error envelope);
 *   report   it is logged and let through;
 *   off      nothing is checked (the default: no level says otherwise).
 *
 * Every refusal or would-be refusal is written to the tenant's compliance decision log with the policy
 * versions that produced it (`allowed: false` in enforce, `allowed: true` with the reason in report;
 * `source: geo.<action>`), and to the server log with its reason code, the action, the country and its
 * source and the account id when there is one — never the IP address. A policy or setting that cannot
 * be read refuses the gated request (`503`, fail closed).
 */
import { createError } from '../../middleware/error.js';
import { currentComplianceTenantId, logDecision as coreLogDecision, resolvePolicy as coreResolvePolicy } from '../service.js';
import { decideGeo, effectiveGeoBlock, resolveLocation, GATED_ACTIONS, EXEMPT_ACTIONS } from './policy.js';
import { createGeoIpLookup } from './geoipLookup.js';
import { loadGeoTrust } from './trust.js';

export const GEO_BLOCKED = 'GEO_BLOCKED';

/**
 * @param {object} [deps]
 * @param {Function} [deps.resolvePolicy] — CORE `resolvePolicy({ tenantId })`
 * @param {() => any} [deps.tenantId] — the request's tenant
 * @param {() => Promise<object>} [deps.trust] — `loadGeoTrust()`
 * @param {{ name: string, lookup(ip: string): Promise<object> }} [deps.lookup]
 * @param {Function|null} [deps.logDecision] — CORE `logDecision`; null: not logged (pure tests)
 * @param {{ info?: Function, warn: Function, error: Function }} [deps.log]
 */
export function createGeoGuard({
  resolvePolicy = coreResolvePolicy,
  tenantId: currentTenant = currentComplianceTenantId,
  trust = () => loadGeoTrust(),
  lookup = createGeoIpLookup(),
  logDecision = coreLogDecision,
  log = console,
} = {}) {
  let headerIgnoredLoggedAt = 0;

  async function record(policy, action, decision, mode, { tenantId, userId }) {
    if (!logDecision) return;
    try {
      await logDecision({
        action,
        allowed: mode !== 'enforce',
        reasons: [{ code: decision.reason, rule: mode === 'enforce' ? decision.rule : `${decision.rule} (report)` }],
        policyVersions: policy.policyVersions,
      }, { tenantId, subjectId: userId, source: `geo.${action}` });
    } catch (e) {
      log.error('[geo-block] the decision could not be logged:', e?.message || e);
    }
  }

  /**
   * The decision for this request, logged.
   * @returns {Promise<{ allow: boolean, mode: string, reason: string|null, flags: string[], country: string|null, source: string }>}
   *   `allow` already applies the mode (report → true)
   */
  async function evaluate(req, action) {
    if (EXEMPT_ACTIONS.includes(action)) return { allow: true, mode: 'off', reason: null, flags: ['EXEMPT_ACTION'], country: null, source: 'none' };
    if (!GATED_ACTIONS.includes(action)) throw new Error(`unknown geo-block action ${action}`);
    const tenantId = currentTenant();
    const policy = await resolvePolicy({ tenantId });
    const geo = effectiveGeoBlock(policy.rules);
    if (geo.mode === 'off') return { allow: true, mode: 'off', reason: null, flags: [], country: null, source: 'none' };

    const location = await resolveLocation(req, await trust(), lookup);
    if (location.headerIgnored && Date.now() - headerIgnoredLoggedAt > 3_600_000) {
      headerIgnoredLoggedAt = Date.now();
      log.warn('[geo-block] a CF-IPCountry header was ignored (the platform does not trust it, or the peer is not a trusted proxy)');
    }
    const decision = decideGeo({ action, location, geo });
    const userId = req?.user?.id ? String(req.user.id) : null;
    if (!decision.allow) {
      const where = `country=${location.country ?? '-'} region=${location.region ?? '-'} source=${location.source}`;
      const prefix = geo.mode === 'enforce' ? '[geo-block] blocked' : '[geo-block] (report only) would block';
      log.warn(`${prefix} tenant=${tenantId ?? '-'} action=${action} reason=${decision.reason} ${where}${userId ? ` user=${userId}` : ''}`);
      await record(policy, action, decision, geo.mode, { tenantId, userId });
    }
    return {
      allow: decision.allow || geo.mode !== 'enforce',
      mode: geo.mode,
      reason: decision.reason,
      flags: decision.flags,
      country: location.country,
      source: location.source,
    };
  }

  /** Express middleware for one action. An unknown action throws here, at wiring time. */
  function middleware(action) {
    if (!GATED_ACTIONS.includes(action) && !EXEMPT_ACTIONS.includes(action)) throw new Error(`unknown geo-block action ${action}`);
    if (EXEMPT_ACTIONS.includes(action)) return (req, res, next) => next();
    return (req, res, next) => {
      evaluate(req, action).then((d) => {
        if (d.allow) return next();
        return next(createError(403, GEO_BLOCKED, 'this service is not available in your jurisdiction'));
      }, (e) => {
        log.error('[geo-block] the geo-block could not decide, request refused:', e?.message || e);
        next(e?.status ? e : createError(503, 'GEO_CONFIG_INVALID', 'the service is temporarily unavailable'));
      });
    };
  }

  /** Whether a request may create an account (a wallet sign-in that creates one, for example). */
  async function registrationAllowed(req) {
    return (await evaluate(req, 'register')).allow;
  }

  /** Whether a GeoIP database is configured and loaded (platform view; never the path). */
  async function geoIpStatus() {
    if (!lookup?.status) return { configured: false, loaded: false };
    await lookup.reload?.(); // a stat; the file is re-read only when it changed
    return lookup.status();
  }

  return { evaluate, middleware, registrationAllowed, geoIpStatus };
}
