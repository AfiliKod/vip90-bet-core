import AuditLog from '../models/AuditLog.js';
import { runWithTenant } from '../tenancy/context.js';
import { createError } from '../middleware/error.js';
import { COMPLIANCE_ACTIONS } from '../compliance/rules.js';
import {
  listDecisions, operatorScopeKey, policyHistory, resolvePolicy, writePolicy,
} from '../compliance/service.js';

/**
 * Tenant-admin compliance API (T2.3, ADR D6): read the effective policy and the
 * decision log, write the operator level. The operator level can only tighten:
 * the merge ignores anything looser than platform and jurisdiction rules.
 */
function tenantIdOf(req) {
  const id = req.tenant?.id;
  if (!id) throw createError(400, 'TENANT_REQUIRED', 'Kiracı kimliği gerekli');
  return id;
}

async function policyView(tenantId) {
  const [effective, history] = await Promise.all([
    resolvePolicy({ tenantId, useCache: false }),
    policyHistory(operatorScopeKey(tenantId), 10),
  ]);
  return {
    effective: { rules: effective.rules, policyVersions: effective.policyVersions },
    levels: effective.levels,
    operator: { current: history[0] ?? null, history },
  };
}

export async function getCompliancePolicy(req, res, next) {
  try {
    res.json(await policyView(tenantIdOf(req)));
  } catch (err) {
    next(err);
  }
}

export async function putOperatorPolicy(req, res, next) {
  try {
    const tenantId = tenantIdOf(req);
    const { rules, note = '', expectedVersion } = req.validated;
    const doc = await writePolicy({
      level: 'operator', tenantId, rules, note, expectedVersion,
      createdVia: req.staff.scope === 'platform' ? 'platform' : 'tenant',
      createdBy: req.staff.id,
    });
    await runWithTenant(tenantId, () => AuditLog.create({
      actorType: 'admin',
      actorUsername: req.staff.username || String(req.staff.id),
      actorScope: req.staff.scope === 'platform' ? 'platform' : 'tenant',
      actorStaffId: req.staff.id,
      onBehalfOfTenantId: tenantId,
      action: 'COMPLIANCE_POLICY_UPDATED',
      category: 'system',
      targetType: 'setting',
      targetId: doc.scopeKey,
      metadata: { level: 'operator', version: doc.version },
    }));
    res.status(201).json({ policy: doc, ...(await policyView(tenantId)) });
  } catch (err) {
    next(err);
  }
}

export async function getComplianceDecisions(req, res, next) {
  try {
    const { limit, subjectId, action } = req.query;
    if (action && !COMPLIANCE_ACTIONS.includes(String(action))) {
      throw createError(400, 'VALIDATION_ERROR', 'Geçersiz işlem');
    }
    if (subjectId && !/^[0-9a-f]{24}$/i.test(String(subjectId))) {
      throw createError(400, 'VALIDATION_ERROR', 'Geçersiz oyuncu kimliği');
    }
    const decisions = await listDecisions(tenantIdOf(req), {
      limit, subjectId: subjectId ? String(subjectId) : null, action: action ? String(action) : null,
    });
    res.json({ decisions });
  } catch (err) {
    next(err);
  }
}
