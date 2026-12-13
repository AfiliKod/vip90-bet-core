import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import * as ctrl from '../controllers/audit.js';

const r = Router();
r.use(requireAdminAuth, requireAdmin, requirePermission('admin:audit:read'));

// List audit logs
r.get('/logs', ctrl.listLogs);

// Get audit statistics
r.get('/stats', ctrl.getStats);

// Export audit logs
r.get('/export', requirePermission('admin:reports:export'), ctrl.exportLogs);

// Get audit logs for a specific target
r.get('/target/:targetType/:targetId', ctrl.getTargetLogs);

export default r;
