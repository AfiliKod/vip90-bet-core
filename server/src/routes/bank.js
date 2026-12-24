import { Router } from 'express';
import { requireAuth, requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import { validate } from '../middleware/validate.js';
import { adminRejectSchema } from '../validators/bank.js';
import * as ctrl from '../controllers/bank.js';

const r = Router();

// Bank transfer is no longer a player payment method (2026-12-15): there is no
// /info, /deposit or /withdraw. Players can still list their past requests and
// staff can still settle the ones left pending.
r.get('/requests', requireAuth, ctrl.getMyRequests);

/* Admin */
r.get('/admin/pending', requireAdminAuth, requireAdmin, requirePermission('admin:bank:read'), ctrl.getAllPending);
r.patch('/admin/pending/:id/approve', requireAdminAuth, requireAdmin, requirePermission('admin:bank:write'), ctrl.approve);
r.patch('/admin/pending/:id/reject', requireAdminAuth, requireAdmin, requirePermission('admin:bank:write'), validate(adminRejectSchema), ctrl.reject);

export default r;