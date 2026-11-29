import { Router } from 'express';
import { createError } from '../middleware/error.js';
import { requireStaff, requireStaffPermission } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { writePolicySchema } from '../validators/compliance.js';
import { getCompliancePolicy, putOperatorPolicy, getComplianceDecisions } from '../controllers/compliance.js';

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

export default router;
