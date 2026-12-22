import { Router } from 'express';
import { getBrandingValues, getSiteName } from '../branding/index.js';
import { getGeoGuard } from '../middleware/geoBlock.js';
import Tenant from '../models/Tenant.js';
import { getCurrentTenantId } from '../tenancy/context.js';
import { brandableTenantName } from '../tenancy/tenantDisplayName.js';

const r = Router();

async function isDbIpGeoIpInUse() {
  try {
    const geoip = await getGeoGuard().geoIpStatus();
    if (!geoip?.loaded) return false;
    return !geoip.databaseType || /db-?ip/i.test(String(geoip.databaseType));
  } catch {
    return false;
  }
}

/**
 * Herkese açık, kimlik doğrulama gerektirmez — sayfa yüklenirken (title,
 * favicon, custom font, logo) en erken anda çağrılır.
 */
r.get('/', async (req, res, next) => {
  try {
    const values = await getBrandingValues();
    let legalEntity = null;
    let tenantName = null;

    const tenantId = getCurrentTenantId();
    if (tenantId) {
      const tenant = await Tenant.findById(tenantId).select('name isDefault legalEntity').lean();
      if (tenant) {
        tenantName = brandableTenantName(tenant);
        legalEntity = tenant.legalEntity || null;
      }
    }

    const geoipAttribution = await isDbIpGeoIpInUse();

    res.set('Cache-Control', 'public, max-age=30');
    // Ayarlanmamış site adı: sunucuyla aynı nötr yedek (kiracı adı, sonra boş).
    if (!values.siteName) values.siteName = (await getSiteName()) || null;
    res.json({ values, legalEntity, tenantName, geoipAttribution });
  } catch (e) { next(e); }
});

export default r;
