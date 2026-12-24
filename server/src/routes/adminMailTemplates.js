import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import { validate } from '../middleware/validate.js';
import {
  createMailTemplateSchema,
  updateMailTemplateSchema,
  sendMailTemplateSchema,
  previewMailSchema,
} from '../validators/adminMailTemplates.js';
import * as ctrl from '../controllers/adminMailTemplates.js';

const r = Router();

// Statik yollar `/:id`'den ÖNCE tanımlanmalı — Express sırayla eşleştirir.
r.get('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.listMailTemplatesHandler);
r.get('/stats', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.mailTemplateStatsHandler);
r.get('/events', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.mailTemplateEventsHandler);
r.get('/logs', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.mailTemplateLogsHandler);
r.post('/preview', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), validate(previewMailSchema), ctrl.previewMailHandler);

r.post('/', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), validate(createMailTemplateSchema), ctrl.createMailTemplateHandler);
r.get('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:read'), ctrl.getMailTemplateHandler);
r.patch('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), validate(updateMailTemplateSchema), ctrl.updateMailTemplateHandler);
r.delete('/:id', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), ctrl.deleteMailTemplateHandler);
r.post('/:id/send', requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), validate(sendMailTemplateSchema), ctrl.sendMailTemplateHandler);

export default r;
