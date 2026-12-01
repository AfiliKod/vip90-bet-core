import Domain from '../models/Domain.js';
import Tenant from '../models/Tenant.js';
import { getTenancyMode, parsePlatformHost } from '../config/tenancy.js';
import { runWithTenant } from '../tenancy/context.js';
import { getDefaultTenantId } from '../tenancy/defaultTenantId.js';

const DOMAIN_CACHE_TTL_MS = 60_000;
const domainHostCache = new Map();

function normalizeHost(host) {
  return String(host || '').trim().toLowerCase().replace(/:(?:80|443)$/, '');
}

// The host name without a port (`[::1]:3000` → `[::1]`): req.hostname carries none.
const hostnameOf = (host) => (host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]);

/** The configured platform host (`host[:port]`, normalized), or null when PLATFORM_HOST is empty or unusable. */
export function platformHostFromEnv(env = process.env) {
  return parsePlatformHost(env.PLATFORM_HOST);
}

// Platform paths are served only on PLATFORM_HOST; a tenant domain never serves them.
// Multi mode refuses to start without it (T9.1 F-7, config/tenancy.js). Only an app built
// without that startup check (test harnesses calling createApp) can get here without one:
// there, outside production, the path alone decides; in production nothing is a platform request.
export function isPlatformRequest(host, req) {
  const platformHost = platformHostFromEnv();
  if (platformHost) return hostnameOf(normalizeHost(host)) === hostnameOf(platformHost);
  if (process.env.NODE_ENV === 'production') return false;
  const path = req?.path || req?.originalUrl || '';
  return path.startsWith('/api/platform') || path.startsWith('/api/partner') || path.startsWith('/console');
}

// A tenant that is not yet live still needs its own staff (go-live checklist,
// credentials, legal entity); only player/public traffic is held back (spec N4).
function isStaffPath(req) {
  const path = req?.path || req?.originalUrl || '';
  return path.startsWith('/api/admin') || path.startsWith('/api/staff') || path.startsWith('/admin');
}

async function findDomainByHost(host) {
  const cached = domainHostCache.get(host);
  if (cached && cached.expiresAt > Date.now()) return cached.domain;

  // Only verified domains resolve (spec §9 G-11): an unverified host never
  // reaches a tenant.
  const domain = await Domain.findOne({ host, verifiedAt: { $ne: null } }).lean();
  domainHostCache.set(host, {
    domain,
    expiresAt: Date.now() + DOMAIN_CACHE_TTL_MS,
  });
  return domain;
}

/** Clear one normalized hostname from the cache, or every cached hostname. */
export function clearDomainHostCache(host = null) {
  if (host === null) {
    domainHostCache.clear();
    return;
  }
  domainHostCache.delete(normalizeHost(host));
}

/**
 * Resolve a host string to a tenant via the Domain collection.
 * Normalizes the host and returns only verified domains.
 * @param {string} host
 * @returns {Promise<{ id: string, brandId: string|null, host: string, isPrimary: boolean, purpose: string|null } | null>}
 */
export async function resolveTenantByHost(host) {
  const normalized = normalizeHost(host);
  const domain = await findDomainByHost(normalized);
  if (!domain) return null;
  return {
    id: String(domain.tenantId),
    brandId: domain.brandId ? String(domain.brandId) : null,
    host: domain.host,
    isPrimary: Boolean(domain.isPrimary),
    purpose: domain.purpose ?? null,
  };
}

/**
 * Resolve the request hostname to a tenant and bind it to the request context.
 *
 * A `suspended` (503) or `closed` (404) tenant is refused, except for a request that
 * `windDownRoute(req, tenant)` accepts (an installed module's `windDownRoutes`: obligations
 * owed to players such as exits). Such a request is bound to the tenant with
 * `req.tenant.status`, and the module decides what it still serves.
 * @param {{
 *   getTenancyMode?: () => 'single'|'multi',
 *   windDownRoute?: (req: import('express').Request, tenant: object) => boolean,
 * }} [options]
 * @returns {import('express').RequestHandler}
 */
export function resolveTenantHost(options = {}) {
  const resolveMode = options.getTenancyMode || getTenancyMode;
  const windDownRoute = options.windDownRoute || (() => false);

  return async function tenantHostResolution(req, res, next) {
    try {
      // Only the trusted internal binding (internalTenant.js) may pre-set the tenant.
      if (req.tenant?.id && req.tenant.source === 'internal') {
        return runWithTenant(req.tenant.id, next, { brandId: req.tenant.brandId ?? null });
      }

      // req.hostname honours X-Forwarded-Host only when Express 'trust proxy' is
      // set; reading the raw header would let any client pick another tenant.
      const host = normalizeHost(req.hostname);
      const tenancyMode = resolveMode();

      if (tenancyMode === 'single') {
        // Single mode never changes behaviour: no DB lookup per request, never 404.
        // Without a default tenant yet (G1 not run), the request continues unbound.
        const defaultTenantId = getDefaultTenantId();
        if (!defaultTenantId) return next();
        req.tenant = {
          id: defaultTenantId,
          brandId: null,
          host,
          isDefault: true,
        };
      } else {
        if (isPlatformRequest(host, req)) {
          req.tenant = null;
          return next();
        }

        const tenant = await resolveTenantByHost(host);
        if (!tenant) {
          return res.status(404).json({ error: 'TENANT_NOT_FOUND', message: 'Domain not registered' });
        }
        const tenantDoc = await Tenant.findById(tenant.id).select('status entitlements').lean();
        if (tenantDoc?.status === 'provisioning' && !isStaffPath(req)) {
          return res.status(503).json({ error: 'TENANT_NOT_READY', message: 'Tenant is currently being provisioned' });
        }
        const windingDown = (tenantDoc?.status === 'suspended' || tenantDoc?.status === 'closed')
          && windDownRoute(req, tenantDoc);
        if (tenantDoc?.status === 'suspended' && !windingDown) {
          return res.status(503).json({ error: 'TENANT_SUSPENDED', message: 'Tenant is suspended' });
        }
        if (tenantDoc?.status === 'closed' && !windingDown) {
          return res.status(404).json({ error: 'TENANT_CLOSED', message: 'Tenant is closed' });
        }
        req.tenant = windingDown ? { ...tenant, status: tenantDoc.status } : tenant;
      }

      return runWithTenant(req.tenant.id, next, { brandId: req.tenant.brandId ?? null });
    } catch (error) {
      return next(error);
    }
  };
}
