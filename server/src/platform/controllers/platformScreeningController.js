import { writePlatformLevelAudit } from '../services/platformAudit.js';
import { screeningSettingsView, writeScreeningSettings, platformStore } from '../../compliance/screening/admin.js';

/**
 * Platform wallet screening layer (compliance/screening/): the platform's own optional provider, asked
 * before every operator's. `provider: none` (or unset) switches it off.
 */
const SCOPE = Object.freeze({ tenantId: null, brandId: null });

export async function getPlatformScreeningSettings(req, res, next) {
  try {
    res.json(await screeningSettingsView(platformStore(), SCOPE, { optional: true }));
  } catch (err) {
    next(err);
  }
}

export async function putPlatformScreeningSettings(req, res, next) {
  try {
    const out = await writeScreeningSettings(platformStore(), { ...SCOPE, scope: 'platform' }, req, { optional: true });
    await writePlatformLevelAudit(req, 'PLATFORM_SCREENING_SETTINGS_UPDATED', {
      targetType: 'setting',
      targetId: 'platformScreening',
      metadata: { settings: req.auditAfter.settings },
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
}
