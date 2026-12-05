import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as ctrl from '../controllers/tournaments.js';

// Player tournaments (spec: docs/superpowers/specs/2026-12-05-tournaments-design.md).
const r = Router();
r.get('/', ctrl.list);
r.get('/:id', ctrl.detail);
r.get('/:id/me', requireAuth, ctrl.me);
r.post('/:id/join', requireAuth, ctrl.join);
export default r;
