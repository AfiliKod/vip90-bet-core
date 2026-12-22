/**
 * Wallet screening gate for CORE's money paths, driven by the compliance policy like the geo-block:
 * `rules.walletScreening.mode` (platform → jurisdiction → operator, strictest wins).
 *
 *   enforce  a screened-out wallet is refused with `403 SCREENING_DENIED`; a provider that cannot answer
 *            refuses with `503 SCREENING_UNAVAILABLE` (fail closed; nothing is reversed or revoked);
 *   report   both are logged and the request goes on;
 *   off      nobody is asked (the default: no level says otherwise).
 *
 * Two layers are asked, the platform's optional provider first, then the operator's own (./layers.js); a
 * refusal by either is a refusal. Every refusal or would-be refusal is written to the tenant's compliance
 * decision log with the policy versions (`source: screening.<action>`, rule
 * `walletScreening.<layer>.<provider>`, `(report)` appended in report mode) and to the server log with the
 * account id, never the provider's credentials.
 */
import { createError } from '../../middleware/error.js';
import { currentComplianceTenantId, logDecision as coreLogDecision, resolvePolicy as coreResolvePolicy } from '../service.js';
import { REASONS } from '../rules.js';
import { createOperatorScreening, createPlatformScreening } from './layers.js';
import { SCREENING_DENIED, SCREENING_UNAVAILABLE } from './index.js';

/** Actions a CORE path screens for (both are compliance actions of the decision log). */
export const SCREENING_ACTIONS = Object.freeze(['deposit', 'withdraw']);

/**
 * @param {object} [deps]
 * @param {Function} [deps.resolvePolicy] — CORE `resolvePolicy({ tenantId })`
 * @param {() => any} [deps.tenantId] — the request's tenant
 * @param {(tenantId: any) => { assess(address: string): Promise<{ allow: boolean, result: object }> }} [deps.operatorLayer]
 * @param {{ assess(address: string): Promise<{ allow: boolean, result: object }> }|null} [deps.platformLayer]
 * @param {Function|null} [deps.logDecision] — CORE `logDecision`; null: not logged (pure tests)
 * @param {{ warn: Function, error: Function }} [deps.log]
 */
export function createWalletScreeningGuard({
  resolvePolicy = coreResolvePolicy,
  tenantId: currentTenant = currentComplianceTenantId,
  operatorLayer = null,
  platformLayer = undefined,
  logDecision = coreLogDecision,
  log = console,
} = {}) {
  const operatorLayers = new Map();
  const operatorFor = operatorLayer ?? ((tenantId) => {
    const key = tenantId ? String(tenantId) : '-';
    if (!operatorLayers.has(key)) operatorLayers.set(key, createOperatorScreening({ tenantId }));
    return operatorLayers.get(key);
  });
  let platform = platformLayer;
  const platformFor = () => (platform === undefined ? (platform = createPlatformScreening()) : platform);

  async function record(policy, action, { code, rule }, mode, { tenantId, userId }) {
    if (!logDecision) return;
    try {
      await logDecision({
        action,
        allowed: mode !== 'enforce',
        reasons: [{ code, rule: mode === 'enforce' ? rule : `${rule} (report)` }],
        policyVersions: policy.policyVersions,
      }, { tenantId, subjectId: userId, source: `screening.${action}` });
    } catch (e) {
      log.error('[screening] the decision could not be logged:', e?.message || e);
    }
  }

  /**
   * Screens `address` for `action` under the request tenant's policy.
   * @param {{ address: string|null, action: 'deposit'|'withdraw', userId?: string|null, unscreenable?: boolean }} input
   *   `unscreenable`: the caller has no address it can screen (e.g. a deposit without a valid source
   *   address); treated like an answer nobody could give (`unavailable`)
   * @returns {Promise<{ mode: string, allow: boolean, outcome: 'off'|'clear'|'screened_out'|'unavailable', result: object|null, layer: string|null }>}
   *   `allow` already applies the mode (report → true). Throws only on a malformed address (400) or an
   *   unreadable policy.
   */
  async function check({ address, action, userId = null, unscreenable = false }) {
    if (!SCREENING_ACTIONS.includes(action)) throw new Error(`unknown screening action ${action}`);
    const tenantId = currentTenant();
    const policy = await resolvePolicy({ tenantId });
    const mode = policy.rules?.walletScreening?.mode || 'off';
    if (mode === 'off') return { mode, allow: true, outcome: 'off', result: null, layer: null };
    const who = { tenantId, userId: userId ? String(userId) : null };
    if (unscreenable) {
      log.warn(`[screening] ${mode === 'enforce' ? 'refused' : '(report only) would refuse'}: no screenable address `
        + `tenant=${tenantId ?? '-'} action=${action}${who.userId ? ` user=${who.userId}` : ''}`);
      await record(policy, action, { code: REASONS.WALLET_SCREENING_UNAVAILABLE, rule: 'walletScreening.address' }, mode, who);
      return { mode, allow: mode !== 'enforce', outcome: 'unavailable', result: null, layer: null };
    }
    const layers = [['platform', platformFor()], ['operator', operatorFor(tenantId)]].filter(([, l]) => l);
    let last = null;
    for (const [layer, svc] of layers) {
      let verdict;
      try {
        verdict = await svc.assess(address);
      } catch (e) {
        if (e?.code !== SCREENING_UNAVAILABLE) throw e;
        const prefix = mode === 'enforce' ? '[screening] refused, provider unavailable' : '[screening] (report only) provider unavailable';
        log.warn(`${prefix} tenant=${tenantId ?? '-'} action=${action} layer=${layer}${who.userId ? ` user=${who.userId}` : ''}`);
        await record(policy, action, { code: REASONS.WALLET_SCREENING_UNAVAILABLE, rule: `walletScreening.${layer}` }, mode, who);
        return { mode, allow: mode !== 'enforce', outcome: 'unavailable', result: null, layer };
      }
      last = verdict.result;
      if (!verdict.allow) {
        const provider = verdict.result?.provider ?? 'unknown';
        const prefix = mode === 'enforce' ? '[screening] refused' : '[screening] (report only) would refuse';
        log.warn(`${prefix} tenant=${tenantId ?? '-'} action=${action} layer=${layer} provider=${provider} `
          + `decision=${verdict.result?.decision ?? '-'}${who.userId ? ` user=${who.userId}` : ''}`);
        await record(policy, action, { code: REASONS.WALLET_SCREENED_OUT, rule: `walletScreening.${layer}.${provider}` }, mode, who);
        return { mode, allow: mode !== 'enforce', outcome: 'screened_out', result: verdict.result, layer };
      }
    }
    return { mode, allow: true, outcome: 'clear', result: last, layer: null };
  }

  /** `check`, throwing the API error when the request may not go on. */
  async function assert(input) {
    const out = await check(input);
    if (out.allow) return out;
    if (out.outcome === 'unavailable') throw createError(503, SCREENING_UNAVAILABLE, 'wallet screening is temporarily unavailable');
    throw createError(403, SCREENING_DENIED, SCREENING_DENIED);
  }

  return { check, assert };
}

let guard = null;

/** The process-wide guard. */
export function getWalletScreeningGuard() {
  guard ??= createWalletScreeningGuard();
  return guard;
}

/** Tests: replace (or with no argument drop) the process-wide guard. */
export function setWalletScreeningGuardForTests(next = null) { guard = next; }
