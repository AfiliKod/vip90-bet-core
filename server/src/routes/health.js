import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import * as ctrl from '../controllers/health.js';

const r = Router();

// Admin — health dashboard
r.get('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getHealthOverview);
r.get('/services', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getServiceHealth);
r.get('/system', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getSystemHealth);
r.get('/metrics', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getMetrics);
r.get('/risk', requireAdminAuth, requireAdmin, requirePermission('admin:risk:read'), ctrl.getRiskStatsHandler);
r.post('/check', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.forceHealthCheck);

export default r;
