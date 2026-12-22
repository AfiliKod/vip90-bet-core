import { Router } from 'express';
import { createError } from '../middleware/error.js';
import { requireStaff, requireStaffPermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { writePolicySchema } from '../validators/compliance.js';
import { getCompliancePolicy, putOperatorPolicy, getComplianceDecisions } from '../controllers/compliance.js';
import { auditLog } from '../middleware/audit.js';
import { screeningSettingsView, writeScreeningSettings, operatorStore } from '../compliance/screening/admin.js';

/**
 * /api/admin/compliance (T2.3): tenant staff. Platform staff reach it read-only
 * unless they hold a platform write grant (enforced by requireStaff('tenant')).
 */
const router = Router();
router.use(requireStaff('tenant'));
router.use((req, res, next) => (req.staff?.scope === 'partner'
  ? next(createError(403, 'FORBIDDEN', 'Partner personeli uyum politikasını yönetemez'))
  : next()));

router.get('/policy', requireStaffPermission('admin:settings:read'), getCompliancePolicy);
router.put('/policy', requireStaffPermission('admin:settings:write'), validate(writePolicySchema), putOperatorPolicy);
router.get('/decisions', requireStaffPermission('admin:settings:read'), getComplianceDecisions);

// Wallet screening: the operator's own provider and credentials (compliance/screening/admin.js).
const screeningScope = (req) => {
  if (!req.tenant?.id) throw createError(400, 'TENANT_REQUIRED', 'Kiracı kimliği gerekli');
  return { tenantId: String(req.tenant.id), brandId: null, scope: 'tenant' };
};
router.get('/screening', requireStaffPermission('admin:settings:read'), (req, res, next) => {
  Promise.resolve().then(async () => {
    const { tenantId, brandId } = screeningScope(req);
    res.json(await screeningSettingsView(operatorStore(), { tenantId, brandId }, { optional: false }));
  }).catch(next);
});
router.put('/screening', requireStaffPermission('admin:settings:write'),
  auditLog('SCREENING_SETTINGS_UPDATED', { captureAfter: true, resource: 'compliance.screening' }),
  (req, res, next) => {
    Promise.resolve().then(async () => {
      res.json(await writeScreeningSettings(operatorStore(), screeningScope(req), req, { optional: false }));
    }).catch(next);
  });

export default router;
