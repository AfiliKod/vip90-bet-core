/**
 * Compliance policy resolver and decision log (T2.3, ADR D6, acceptance N2).
 *
 *   resolvePolicy({ tenantId, jurisdictionId? })  platform → jurisdiction(s) → operator
 *   evaluate(action, subject, options)            resolve + decide + log
 *   writePolicy({ level, ... })                   append a new policy version
 *
 * Levels are merged with `mergeRules`: the strictest value wins for every hard
 * stop, so an operator can tighten but never loosen platform or jurisdiction
 * rules. When no platform policy is stored, the shipped platform default (data,
 * not code) applies as version 0, which reproduces pre-resolver behaviour.
 */
import mongoose from 'mongoose';
import CompliancePolicy from '../models/CompliancePolicy.js';
import ComplianceDecision from '../models/ComplianceDecision.js';
import Tenant from '../models/Tenant.js';
import Jurisdiction from '../models/Jurisdiction.js';
import { createError } from '../middleware/error.js';
import { getTenancyMode } from '../config/tenancy.js';
import { getCurrentTenantId, runWithTenant } from '../tenancy/context.js';
import { getDefaultTenantId } from '../tenancy/defaultTenantId.js';
import { evaluatePolicy, mergeRules, normalizeRules, normalizeWalletScreening, isLegacyTronEnforce, POLICY_LEVELS } from './rules.js';
import { assertTronEnforceAllowed } from './screening/tron.js';
import { loadJurisdictionPolicies, loadPlatformDefault } from './data.js';

export const PLATFORM_SCOPE_KEY = 'platform';
export const jurisdictionScopeKey = (id) => `jurisdiction:${String(id)}`;
export const operatorScopeKey = (tenantId) => `operator:${String(tenantId)}`;

const CACHE_TTL_MS = 30 * 1000;
const cache = new Map();

/** Drop every cached effective policy (called after each policy write). */
export function invalidatePolicyCache() {
  cache.clear();
}

/**
 * Fail fast instead of buffering when the database is not connected: callers
 * that can fall back (the KYC gate) decide what an unknown policy means.
 */
function assertConnected() {
  if (mongoose.connection.readyState !== 1) {
    throw createError(503, 'COMPLIANCE_POLICY_UNAVAILABLE', 'Compliance policy is unavailable');
  }
}

function asObjectId(value, code = 'INVALID_ID') {
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (typeof value === 'string' && mongoose.isObjectIdOrHexString(value)) return new mongoose.Types.ObjectId(value);
  throw createError(400, code, 'Invalid id');
}

/** Tenant id of the ambient request; the default tenant in single mode. */
export function currentComplianceTenantId() {
  return getCurrentTenantId() ?? (getTenancyMode() === 'single' ? getDefaultTenantId() : null);
}

/** Current (highest) version of one scope, or null. */
export async function latestPolicy(scopeKey) {
  return CompliancePolicy.findOne({ scopeKey }).sort({ version: -1 }).lean();
}

/** Newest-first versions of one scope. */
export async function policyHistory(scopeKey, limit = 20) {
  return CompliancePolicy.find({ scopeKey }).sort({ version: -1 }).limit(Math.min(Math.max(Number(limit) || 20, 1), 100)).lean();
}

/**
 * Effective policy for a tenant.
 * @param {{ tenantId?: any, jurisdictionId?: any, useCache?: boolean }} [options]
 *   tenantId        null → platform level only
 *   jurisdictionId  restrict the jurisdiction level to this one (must be linked
 *                   to the tenant when the tenant has links)
 * @returns {Promise<{ tenantId, rules, levels, policyVersions }>}
 */
export async function resolvePolicy({ tenantId = null, jurisdictionId = null, useCache = true } = {}) {
  assertConnected();
  const key = `${tenantId ? String(tenantId) : '-'}|${jurisdictionId ? String(jurisdictionId) : '-'}`;
  const hit = useCache ? cache.get(key) : null;
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.policy;

  let jurisdictionIds = [];
  if (tenantId) {
    // An unknown tenant has no jurisdiction links; platform and any stored
    // operator level still apply (never fewer rules than the platform).
    const tenant = await Tenant.findById(asObjectId(tenantId, 'TENANT_NOT_FOUND')).select('jurisdictionIds').lean();
    jurisdictionIds = (tenant?.jurisdictionIds || []).map(String);
  }
  if (jurisdictionId) {
    const wanted = String(asObjectId(jurisdictionId));
    if (jurisdictionIds.length && !jurisdictionIds.includes(wanted)) {
      throw createError(400, 'JURISDICTION_NOT_LINKED', 'Jurisdiction is not linked to this tenant');
    }
    jurisdictionIds = [wanted];
  }

  const [platformDoc, catalogue, jurisdictionDocs, operatorDoc] = await Promise.all([
    latestPolicy(PLATFORM_SCOPE_KEY),
    jurisdictionIds.length ? Jurisdiction.find({ _id: { $in: jurisdictionIds } }).select('code').lean() : [],
    Promise.all(jurisdictionIds.map((id) => latestPolicy(jurisdictionScopeKey(id)))),
    tenantId ? latestPolicy(operatorScopeKey(tenantId)) : null,
  ]);

  const platform = platformDoc
    ? { version: platformDoc.version, source: 'stored', rules: normalizeRules(platformDoc.rules) }
    : { version: 0, source: 'default', rules: normalizeRules(loadPlatformDefault().rules) };
  const codes = new Map(catalogue.map((j) => [String(j._id), j.code]));
  // A linked jurisdiction without a stored policy contributes no rules and is
  // reported with version null, so the gap is visible in every decision.
  const jurisdiction = jurisdictionIds.map((id, i) => ({
    id,
    code: codes.get(id) ?? null,
    version: jurisdictionDocs[i]?.version ?? null,
    rules: normalizeRules(jurisdictionDocs[i]?.rules),
  }));
  const operator = operatorDoc ? { version: operatorDoc.version, rules: normalizeRules(operatorDoc.rules) } : null;

  const policy = {
    tenantId: tenantId ? String(tenantId) : null,
    rules: mergeRules([platform.rules, ...jurisdiction.map((j) => j.rules), operator?.rules ?? {}]),
    levels: { platform, jurisdiction, operator },
    policyVersions: {
      platform: platform.version,
      jurisdiction: jurisdiction.map(({ id, code, version }) => ({ id, code, version })),
      operator: operator?.version ?? null,
    },
  };
  cache.set(key, { at: Date.now(), policy });
  return policy;
}

let warnedUnscoped = false;

/**
 * Append a decision to the tenant's log. Without a tenant (only possible
 * before the default tenant exists) there is nowhere to log; that is reported
 * once and the decision is returned unlogged.
 */
export async function logDecision(decision, { tenantId, subjectId = null, source = null } = {}) {
  if (!tenantId) {
    if (!warnedUnscoped) {
      warnedUnscoped = true;
      console.warn('[compliance] decision without a tenant is not logged (no default tenant yet)');
    }
    return null;
  }
  return runWithTenant(tenantId, () => ComplianceDecision.create({
    tenantId: asObjectId(tenantId),
    action: decision.action,
    allowed: decision.allowed,
    reasons: decision.reasons.map(({ code, rule }) => ({ code, rule })),
    policyVersions: {
      platform: decision.policyVersions.platform,
      jurisdiction: decision.policyVersions.jurisdiction.map(({ id, code, version }) => ({ id, code, version })),
      operator: decision.policyVersions.operator,
    },
    subjectType: subjectId ? 'player' : 'none',
    subjectId: subjectId ? asObjectId(subjectId) : null,
    source,
  }));
}

/**
 * Resolve, decide and log. Fail closed: if the policy cannot be resolved or
 * the decision cannot be logged, this throws and the action does not proceed.
 * @param {string} action
 * @param {object} subject see `evaluatePolicy`; `userId` becomes the logged subject id
 * @param {{ tenantId?: any, jurisdictionId?: any, source?: string, now?: Date, policy?: object }} [options]
 */
export async function evaluate(action, subject = {}, {
  tenantId = currentComplianceTenantId(),
  jurisdictionId = null,
  source = null,
  now = new Date(),
  policy = null,
} = {}) {
  const effective = policy ?? await resolvePolicy({ tenantId, jurisdictionId });
  const decision = evaluatePolicy(effective, action, subject, { now });
  const row = await logDecision(decision, { tenantId, subjectId: subject.userId ?? null, source });
  return { ...decision, decisionId: row?._id ?? null };
}

function toStoredRules(rules) {
  const n = normalizeRules(rules);
  return {
    blockedCountries: n.blockedCountries,
    minimumAge: n.minimumAge,
    kycRequiredFor: n.kycRequiredFor,
    allowedCurrencies: n.allowedCurrencies ?? undefined,
    blockedProducts: n.blockedProducts,
    depositLimits: n.depositLimits,
    selfExclusionRequired: rules?.selfExclusionRequired === true ? true : null,
    // Stored only when the level states something about the geo-block.
    geoBlock: hasGeoOpinion(n.geoBlock) ? n.geoBlock : undefined,
    walletScreening: n.walletScreening.mode || n.walletScreening.tron ? n.walletScreening : undefined,
  };
}

/**
 * The TRON rule of a write (compliance/rules.js `walletScreening.tron`):
 * - stated: kept (`enforce` is checked by the caller);
 * - not stated with `mode: enforce`: `monitor` (the default) is stored, unless the level's current version
 *   is a legacy enforce (stored before the rule existed); then the write keeps it legacy, so re-saving a
 *   policy for another reason never changes how its TRON deposits are screened.
 */
function walletScreeningToStore(rules, latest) {
  const ws = normalizeWalletScreening(rules?.walletScreening);
  if (ws.mode === 'enforce' && !ws.tron && !isLegacyTronEnforce(normalizeWalletScreening(latest?.rules?.walletScreening))) {
    ws.tron = 'monitor';
  }
  return ws;
}

const hasGeoOpinion = (g) => Boolean(g.mode || g.unknownCountry || g.unknownRegion || g.blockedRegions.length);

/**
 * Append a new version for one scope.
 * @param {{ level: 'platform'|'jurisdiction'|'operator', jurisdictionId?: any, tenantId?: any,
 *   rules: object, note?: string, expectedVersion?: number, createdVia?: string, createdBy?: any }} input
 *   expectedVersion  optimistic lock: the version the writer last read (0 = none yet)
 *   tronDeps         tests: stores/env for the `walletScreening.tron: enforce` check (screening/tron.js)
 */
export async function writePolicy({
  level, jurisdictionId = null, tenantId = null, rules = {}, note = '',
  expectedVersion, createdVia = 'system', createdBy = null, tronDeps,
}) {
  assertConnected();
  if (!POLICY_LEVELS.includes(level)) throw createError(400, 'INVALID_POLICY_LEVEL', 'Invalid policy level');
  let scopeKey = PLATFORM_SCOPE_KEY;
  let jId = null;
  let tId = null;
  if (level === 'jurisdiction') {
    jId = asObjectId(jurisdictionId, 'JURISDICTION_NOT_FOUND');
    if (!(await Jurisdiction.exists({ _id: jId }))) throw createError(404, 'JURISDICTION_NOT_FOUND', 'Jurisdiction not found');
    scopeKey = jurisdictionScopeKey(jId);
  } else if (level === 'operator') {
    tId = asObjectId(tenantId, 'TENANT_NOT_FOUND');
    if (!(await Tenant.exists({ _id: tId }))) throw createError(404, 'TENANT_NOT_FOUND', 'Tenant not found');
    scopeKey = operatorScopeKey(tId);
  }

  const latest = await latestPolicy(scopeKey);
  const current = latest?.version ?? 0;
  if (expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== current) {
    throw createError(409, 'POLICY_VERSION_CONFLICT', 'Policy changed since it was read', { currentVersion: current });
  }
  const walletScreening = walletScreeningToStore(rules, latest);
  if (walletScreening.tron === 'enforce') await assertTronEnforceAllowed({ level, tenantId: tId, deps: tronDeps });
  try {
    const doc = await CompliancePolicy.create({
      scopeKey, level, jurisdictionId: jId, tenantId: tId, version: current + 1,
      rules: toStoredRules({ ...rules, walletScreening }), note, createdVia, createdBy: createdBy || null,
    });
    invalidatePolicyCache();
    return doc.toObject();
  } catch (error) {
    if (error?.code === 11000) {
      throw createError(409, 'POLICY_VERSION_CONFLICT', 'Policy changed concurrently', { currentVersion: current + 1 });
    }
    throw error;
  }
}

/**
 * Seed the shipped policy data (platform default + every jurisdiction file).
 * Idempotent: existing catalogue entries and existing policies are left as they
 * are; only missing ones are created at version 1.
 * @param {{ dir?: string }} [options] data directory (tests)
 */
export async function seedCompliancePolicies({ dir } = {}) {
  assertConnected();
  const result = { platform: 'present', jurisdictions: [] };
  const insertFirst = async (fields) => {
    if (await latestPolicy(fields.scopeKey)) return 'present';
    try {
      await CompliancePolicy.create({ ...fields, version: 1, createdVia: 'seed' });
      return 'created';
    } catch (error) {
      if (error?.code === 11000) return 'present';
      throw error;
    }
  };

  const platform = loadPlatformDefault(dir);
  result.platform = await insertFirst({
    scopeKey: PLATFORM_SCOPE_KEY, level: 'platform', rules: toStoredRules(platform.rules), note: platform.note || '',
  });

  for (const data of loadJurisdictionPolicies(dir)) {
    const code = String(data.jurisdiction.code).toUpperCase();
    let catalogue = 'present';
    let entry = await Jurisdiction.findOne({ code }).select('_id').lean();
    if (!entry) {
      try {
        entry = await Jurisdiction.create({ ...data.jurisdiction, code, isDefault: false });
        catalogue = 'created';
      } catch (error) {
        if (error?.code !== 11000) throw error;
        entry = await Jurisdiction.findOne({ code }).select('_id').lean();
      }
    }
    const policy = await insertFirst({
      scopeKey: jurisdictionScopeKey(entry._id), level: 'jurisdiction', jurisdictionId: entry._id,
      rules: toStoredRules(data.rules), note: data.note || '',
    });
    result.jurisdictions.push({ code, jurisdictionId: String(entry._id), catalogue, policy });
  }
  invalidatePolicyCache();
  return result;
}

/** Newest decisions of one tenant (tenant-scoped read). */
export async function listDecisions(tenantId, { limit = 50, subjectId = null, action = null } = {}) {
  const id = asObjectId(tenantId);
  const filter = { tenantId: id };
  if (subjectId) filter.subjectId = asObjectId(subjectId);
  if (action) filter.action = action;
  return runWithTenant(id, () => ComplianceDecision.find(filter)
    .sort({ createdAt: -1 })
    .limit(Math.min(Math.max(Number(limit) || 50, 1), 200))
    .lean());
}

/** Link a tenant to catalogue jurisdictions (platform action). */
export async function setTenantJurisdictions(tenantId, jurisdictionIds) {
  const tId = asObjectId(tenantId, 'TENANT_NOT_FOUND');
  const ids = [...new Set(jurisdictionIds.map((id) => String(asObjectId(id, 'JURISDICTION_NOT_FOUND'))))];
  const found = await Jurisdiction.countDocuments({ _id: { $in: ids } });
  if (found !== ids.length) throw createError(404, 'JURISDICTION_NOT_FOUND', 'Jurisdiction not found');
  const tenant = await Tenant.findByIdAndUpdate(tId, { $set: { jurisdictionIds: ids } }, { new: true })
    .select('key name jurisdictionIds').lean();
  if (!tenant) throw createError(404, 'TENANT_NOT_FOUND', 'Tenant not found');
  invalidatePolicyCache();
  return tenant;
}
