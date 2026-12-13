import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import * as ctrl from '../controllers/multiCurrency.js';

const r = Router();

// Admin — currencies
r.get('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getAllCurrenciesHandler);
r.get('/default', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getDefaultCurrencyHandler);
r.get('/stats', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getCurrencyStatsHandler);
r.get('/:code', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getCurrencyByCodeHandler);
r.post('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.createCurrencyHandler);
r.patch('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.updateCurrencyHandler);
r.delete('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.deleteCurrencyHandler);
r.post('/convert', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.convertAmountHandler);
r.patch('/:id/rate', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.updateExchangeRateHandler);
r.post('/rates/bulk', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.bulkUpdateExchangeRatesHandler);

export default r;
