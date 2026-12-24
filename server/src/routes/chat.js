import { Router } from 'express';
import { requireAuth, requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import { validate } from '../middleware/validate.js';
import { auditLog } from '../middleware/audit.js';
import { createDemoAdminBlock } from '../middleware/demoAdmin.js';
import { createRoomSchema, updateRoomSchema, banUserSchema, muteUserSchema } from '../validators/chat.js';
import * as ctrl from '../controllers/chat.js';
import User from '../models/User.js';

// V1 deseni (routes/admin.js) — demo yönetici sohbet moderasyonunda da
// yıkıcı işlem yapamaz (oda sil, mesaj sil, kullanıcı yasakla/sustur).
const blockDemoAdmin = createDemoAdminBlock({
  getUserById: (id) => (id ? User.findById(id).select('isDemoAdmin').lean() : null),
});

const r = Router();

// Public — oda listesi ve mesaj geçmişi (giriş yapmış herkes)
r.get('/rooms', requireAuth, ctrl.listPublicRooms);
r.get('/rooms/:slug/messages', requireAuth, ctrl.getRoomMessagesHandler);

// Admin — oda yönetimi
r.get('/admin/rooms', requireAdminAuth, requireAdmin, requirePermission('admin:support:read'), ctrl.listAllRooms);
r.post('/admin/rooms', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_ROOM_CREATE'), validate(createRoomSchema), ctrl.createRoomHandler);
r.patch('/admin/rooms/:id', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_ROOM_UPDATE'), validate(updateRoomSchema), ctrl.updateRoomHandler);
r.delete('/admin/rooms/:id', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_ROOM_DELETE'), ctrl.deleteRoomHandler);

// Admin — moderasyon
r.post('/admin/rooms/:id/ban', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_BAN'), validate(banUserSchema), ctrl.banUserHandler);
r.delete('/admin/rooms/:id/ban/:userId', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_UNBAN'), ctrl.unbanUserHandler);
r.post('/admin/rooms/:id/mute', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_MUTE'), validate(muteUserSchema), ctrl.muteUserHandler);
r.delete('/admin/rooms/:id/mute/:userId', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_UNMUTE'), ctrl.unmuteUserHandler);
r.delete('/admin/messages/:id', requireAdminAuth, requireAdmin, requirePermission('admin:support:write'), blockDemoAdmin, auditLog('CHAT_MESSAGE_DELETE'), ctrl.deleteMessageHandler);

// Admin — moderasyon geçmişi
r.get('/admin/rooms/:id/moderation', requireAdminAuth, requireAdmin, requirePermission('admin:support:read'), ctrl.getModerationHistoryHandler);

export default r;
