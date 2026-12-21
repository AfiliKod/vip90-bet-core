import { Router } from 'express';
import { requireAdminAuth, requireAdmin } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import { validate } from '../middleware/validate.js';
import { auditLog } from '../middleware/audit.js';
import { createDemoAdminBlock } from '../middleware/demoAdmin.js';
import User from '../models/User.js';
import * as ctrl from '../controllers/tournaments.js';
import {
  createTournamentSchema, updateTournamentSchema, addDemoPlayersSchema, autopilotSchema,
} from '../validators/tournaments.js';

const blockDemoAdmin = createDemoAdminBlock({
  getUserById: (id) => (id ? User.findById(id).select('isDemoAdmin').lean() : null),
});
// requireAdminAuth: tenant staff tokens (multi mode) as well as player-admin tokens (single mode).
const read = [requireAdminAuth, requireAdmin, requirePermission('admin:settings:read')];
const write = [requireAdminAuth, requireAdmin, requirePermission('admin:settings:write'), blockDemoAdmin];
const audited = (action) => auditLog(action, { resource: 'tournament', captureAfter: true });

// Admin — tournaments. Money moves only through settle (prizes) and cancel (refunds).
const r = Router();
r.get('/', ...read, ctrl.adminList);
r.post('/demo/autopilot', ...write, validate(autopilotSchema), audited('TOURNAMENT_DEMO_AUTOPILOT'), ctrl.adminSetAutopilot);
r.get('/:id', ...read, ctrl.adminGet);
r.post('/', ...write, validate(createTournamentSchema), audited('TOURNAMENT_CREATE'), ctrl.adminCreate);
r.patch('/:id', ...write, validate(updateTournamentSchema), audited('TOURNAMENT_UPDATE'), ctrl.adminUpdate);
r.delete('/:id', ...write, audited('TOURNAMENT_DELETE'), ctrl.adminDelete);
r.post('/:id/publish', ...write, audited('TOURNAMENT_PUBLISH'), ctrl.adminPublish);
r.post('/:id/end', ...write, audited('TOURNAMENT_END'), ctrl.adminEndNow);
r.post('/:id/refresh', ...write, ctrl.adminRefresh);
r.post('/:id/settle', ...write, audited('TOURNAMENT_SETTLE'), ctrl.adminSettle);
r.post('/:id/cancel', ...write, audited('TOURNAMENT_CANCEL'), ctrl.adminCancel);
r.post('/:id/demo-players', ...write, validate(addDemoPlayersSchema), audited('TOURNAMENT_DEMO_PLAYERS'), ctrl.adminAddDemoPlayers);
export default r;
