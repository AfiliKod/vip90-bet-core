import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import * as ctrl from '../controllers/multiBrand.js';

const r = Router();

// Admin — brands
r.get('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getAllBrandsHandler);
r.get('/default', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getDefaultBrandHandler);
r.get('/stats', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getBrandStatsHandler);
r.get('/slug/:slug', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getBrandBySlugHandler);
r.get('/domain/:domain', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getBrandByDomainHandler);
r.get('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getBrandByIdHandler);
r.post('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.createBrandHandler);
r.patch('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.updateBrandHandler);
r.delete('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.deleteBrandHandler);
r.post('/:id/domains', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.addDomainHandler);
r.delete('/:id/domains/:domain', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.removeDomainHandler);
r.patch('/:id/domains/:domain/primary', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.setPrimaryDomainHandler);

export default r;
