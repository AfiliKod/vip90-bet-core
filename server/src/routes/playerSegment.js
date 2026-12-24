import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import * as ctrl from '../controllers/playerSegment.js';

const r = Router();

// Admin — player segments
r.get('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getSegmentsHandler);
r.post('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.createSegmentHandler);
r.get('/slug/:slug', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getSegmentBySlugHandler);
r.get('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getSegmentById);
r.patch('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.updateSegment);
r.delete('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.deleteSegment);
r.post('/:id/compute', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.computeSegmentPlayers);
r.get('/:id/players', requireAdminAuth, requireAdmin, requirePermission('admin:users:read'), ctrl.getSegmentPlayers);
r.get('/:id/stats', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getSegmentStats);
r.post('/update-stats', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.updateAllSegmentStatsHandler);

export default r;
