import User from '../models/User.js';
import { createError } from './error.js';
import { kycState } from './kycGate.js';
import { REASONS, subjectNeeds } from '../compliance/rules.js';
import { currentComplianceTenantId, evaluate, resolvePolicy } from '../compliance/service.js';
import { depositTotals } from '../services/responsibleGaming.js';

/** Map a denied decision to the error a client already knows. */
export function complianceError(decision) {
  const codes = decision.reasons.map((r) => r.code);
  const details = { reasons: codes, decisionId: decision.decisionId ? String(decision.decisionId) : null };
  if (codes.includes(REASONS.AGE_BELOW_MINIMUM)) {
    return createError(403, 'AGE_NOT_ELIGIBLE', `${decision.requirements.minimumAge} yaşından küçük oyuncular bu işlemi yapamaz`, details);
  }
  if (codes.includes(REASONS.KYC_REQUIRED)) {
    return createError(403, 'KYC_REQUIRED', 'Bu işlem için kimlik doğrulaması (KYC) gerekiyor', details);
  }
  if (codes.includes(REASONS.DEPOSIT_LIMIT_EXCEEDED)) {
    return createError(403, 'LIMIT_EXCEEDED', 'Bu işlem uyum politikasındaki limiti aşıyor', details);
  }
  return createError(403, 'COMPLIANCE_BLOCKED', 'Bu işlem uyum politikası nedeniyle engellendi', details);
}

/**
 * Compliance gate for a player action (T2.3, ADR D6). Resolves the effective
 * policy of the request's tenant, loads only the subject facts the policy
 * needs, decides, logs the decision with its policy versions and blocks on a
 * hard stop. Fail closed: an unreadable policy or an unwritable log stops the
 * action. With the platform default policy nothing applies to deposits, so the
 * gate only adds the decision log row.
 *
 * @param {string} action
 * @param {{ source?: string, getSubject?: (req) => object, findUser?: Function, kyc?: object }} [options]
 */
export function enforceCompliance(action, {
  source = null,
  getSubject = () => ({}),
  findUser = (id) => User.findById(id).select('dateOfBirth dailyStats weeklyStats monthlyStats').lean(),
  kyc = {},
} = {}) {
  return async function complianceGate(req, res, next) {
    try {
      if (!req.user?.id) return next(createError(401, 'UNAUTHORIZED', 'Token gerekli'));
      const tenantId = currentComplianceTenantId();
      const policy = await resolvePolicy({ tenantId });
      const needs = subjectNeeds(policy.rules, action);
      const subject = { userId: req.user.id, ...getSubject(req) };
      if (needs.dateOfBirth || needs.depositTotals) {
        const user = await findUser(req.user.id);
        subject.dateOfBirth = user?.dateOfBirth ?? null;
        if (needs.depositTotals) subject.depositTotals = depositTotals(user);
      }
      if (needs.kyc) subject.kyc = (await kycState(req.user.id, kyc)).state;
      const decision = await evaluate(action, subject, { tenantId, policy, source });
      if (decision.allowed) return next();
      return next(complianceError(decision));
    } catch (error) {
      return next(error);
    }
  };
}
