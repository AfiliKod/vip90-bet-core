import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import * as ctrl from '../controllers/multiJurisdiction.js';

const r = Router();

// Admin — jurisdictions
r.get('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getAllJurisdictionsHandler);
r.get('/default', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getDefaultJurisdictionHandler);
r.get('/stats', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getJurisdictionStatsHandler);
r.get('/code/:code', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getJurisdictionByCodeHandler);
r.get('/code/:code/compliance', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getComplianceRulesHandler);
r.get('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getJurisdictionByIdHandler);
r.post('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.createJurisdictionHandler);
r.patch('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.updateJurisdictionHandler);
r.delete('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.deleteJurisdictionHandler);
r.post('/eligibility', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.checkPlayerEligibilityHandler);

export default r;
