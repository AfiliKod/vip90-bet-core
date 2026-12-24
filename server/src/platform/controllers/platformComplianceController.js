import { writePlatformLevelAudit } from '../services/platformAudit.js';
import { normalizeRules } from '../../compliance/rules.js';
import { loadPlatformDefault } from '../../compliance/data.js';
import {
  PLATFORM_SCOPE_KEY, jurisdictionScopeKey, policyHistory, resolvePolicy,
  setTenantJurisdictions, writePolicy,
} from '../../compliance/service.js';
import { createError } from '../../middleware/error.js';
import { geoTrustView, writeGeoTrust } from '../../compliance/geo/trust.js';
import { getGeoGuard } from '../../middleware/geoBlock.js';

/**
 * Platform-only compliance API (T2.3, ADR D6): platform and jurisdiction
 * policy levels, tenant ↔ jurisdiction links, a tenant's effective policy.
 */
const isId = (v) => /^[0-9a-f]{24}$/i.test(String(v || ''));
function idParam(req, name, code) {
  const value = req.params[name];
  if (!isId(value)) throw createError(404, code, 'Not found');
  return value;
}

async function levelView(scopeKey, fallback = null) {
  const history = await policyHistory(scopeKey, 20);
  return { current: history[0] ?? fallback, history };
}

async function audit(req, doc) {
  await writePlatformLevelAudit(req, 'COMPLIANCE_POLICY_UPDATED', {
    targetType: 'setting',
    targetId: doc.scopeKey,
    metadata: { level: doc.level, version: doc.version },
  });
}

export async function getPlatformPolicy(req, res, next) {
  try {
    const shipped = loadPlatformDefault();
    res.json(await levelView(PLATFORM_SCOPE_KEY, {
      scopeKey: PLATFORM_SCOPE_KEY, level: 'platform', version: 0, source: 'default',
      rules: normalizeRules(shipped.rules), note: shipped.note,
    }));
  } catch (err) {
    next(err);
  }
}

export async function putPlatformPolicy(req, res, next) {
  try {
    const { rules, note = '', expectedVersion } = req.validated;
    const doc = await writePolicy({ level: 'platform', rules, note, expectedVersion, createdVia: 'platform', createdBy: req.staff.id });
    await audit(req, doc);
    res.status(201).json({ policy: doc });
  } catch (err) {
    next(err);
  }
}

export async function getJurisdictionPolicy(req, res, next) {
  try {
    const id = idParam(req, 'jurisdictionId', 'JURISDICTION_NOT_FOUND');
    res.json(await levelView(jurisdictionScopeKey(id)));
  } catch (err) {
    next(err);
  }
}

export async function putJurisdictionPolicy(req, res, next) {
  try {
    const jurisdictionId = idParam(req, 'jurisdictionId', 'JURISDICTION_NOT_FOUND');
    const { rules, note = '', expectedVersion } = req.validated;
    const doc = await writePolicy({
      level: 'jurisdiction', jurisdictionId, rules, note, expectedVersion, createdVia: 'platform', createdBy: req.staff.id,
    });
    await audit(req, doc);
    res.status(201).json({ policy: doc });
  } catch (err) {
    next(err);
  }
}

export async function getTenantEffectivePolicy(req, res, next) {
  try {
    const tenantId = idParam(req, 'id', 'TENANT_NOT_FOUND');
    const effective = await resolvePolicy({ tenantId, useCache: false });
    res.json({ rules: effective.rules, policyVersions: effective.policyVersions, levels: effective.levels });
  } catch (err) {
    next(err);
  }
}

export async function putTenantJurisdictions(req, res, next) {
  try {
    const tenantId = idParam(req, 'id', 'TENANT_NOT_FOUND');
    const tenant = await setTenantJurisdictions(tenantId, req.validated.jurisdictionIds);
    await writePlatformLevelAudit(req, 'TENANT_JURISDICTIONS_UPDATED', {
      targetType: 'setting',
      targetId: tenantId,
      metadata: { jurisdictionIds: tenant.jurisdictionIds.map(String) },
    });
    res.json({ tenant });
  } catch (err) {
    next(err);
  }
}

/** Platform setting of the geo-block: whether the country header is trusted (compliance/geo/trust.js). */
export async function getGeoTrustSettings(req, res, next) {
  try {
    res.json({ settings: await geoTrustView(), geoip: await getGeoGuard().geoIpStatus() });
  } catch (err) {
    next(err);
  }
}

export async function putGeoTrustSettings(req, res, next) {
  try {
    const settings = await writeGeoTrust(req.validated, { adminId: req.staff.id });
    await writePlatformLevelAudit(req, 'GEO_TRUST_SETTINGS_UPDATED', {
      targetType: 'setting',
      targetId: 'geo',
      metadata: { trustCountryHeader: settings.trustCountryHeader, trustedProxyCidrs: settings.trustedProxyCidrs },
    });
    res.json({ settings, geoip: await getGeoGuard().geoIpStatus() });
  } catch (err) {
    next(err?.code === 'GEO_CONFIG_INVALID' ? createError(400, 'VALIDATION_ERROR', err.message) : err);
  }
}
