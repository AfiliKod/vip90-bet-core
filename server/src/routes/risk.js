import { Router } from 'express';
import { requireAdminAuth } from '../middleware/auth.js';
import { requirePermission } from '../services/permissions.js';
import { validate } from '../middleware/validate.js';
import {
  evaluateSchema,
  overrideSchema,
  resolveFindingSchema,
  dismissFindingSchema,
  reviewFindingSchema,
  createRuleSchema,
  updateRuleSchema,
  toggleRuleSchema,
} from '../validators/risk.js';
import {
  getPlayerRisk,
  getRiskDashboard,
  manualOverride,
  resolveFinding,
  dismissFinding,
  reviewFinding,
  getFindingHistory,
  getEvaluationHistory,
  listActiveFindings,
  triggerEvaluation,
  listRules,
  getRule,
  createRiskRule,
  updateRiskRule,
  deleteRiskRule,
  toggleRiskRule,
  getRiskSignals,
} from '../controllers/risk.js';

const router = Router();

router.get('/dashboard', requireAdminAuth, requirePermission('admin:risk:read'), getRiskDashboard);
router.get('/findings', requireAdminAuth, requirePermission('admin:risk:read'), listActiveFindings);
router.get('/player/:playerId', requireAdminAuth, requirePermission('admin:risk:read'), getPlayerRisk);
router.get('/player/:playerId/findings', requireAdminAuth, requirePermission('admin:risk:read'), getFindingHistory);
router.get('/player/:playerId/evaluations', requireAdminAuth, requirePermission('admin:risk:read'), getEvaluationHistory);
router.get('/player/:playerId/signals', requireAdminAuth, requirePermission('admin:risk:read'), getRiskSignals);
router.post('/player/:playerId/evaluate', requireAdminAuth, requirePermission('admin:risk:review'), validate(evaluateSchema), triggerEvaluation);
router.post('/player/:playerId/override', requireAdminAuth, requirePermission('admin:risk:write'), validate(overrideSchema), manualOverride);

router.post('/findings/:findingId/resolve', requireAdminAuth, requirePermission('admin:risk:review'), validate(resolveFindingSchema), resolveFinding);
router.post('/findings/:findingId/dismiss', requireAdminAuth, requirePermission('admin:risk:review'), validate(dismissFindingSchema), dismissFinding);
router.post('/findings/:findingId/review', requireAdminAuth, requirePermission('admin:risk:review'), validate(reviewFindingSchema), reviewFinding);

router.get('/rules', requireAdminAuth, requirePermission('admin:risk:rules'), listRules);
router.get('/rules/:ruleId', requireAdminAuth, requirePermission('admin:risk:rules'), getRule);
router.post('/rules', requireAdminAuth, requirePermission('admin:risk:rules'), validate(createRuleSchema), createRiskRule);
router.put('/rules/:ruleId', requireAdminAuth, requirePermission('admin:risk:rules'), validate(updateRuleSchema), updateRiskRule);
router.delete('/rules/:ruleId', requireAdminAuth, requirePermission('admin:risk:rules'), deleteRiskRule);
router.patch('/rules/:ruleId/toggle', requireAdminAuth, requirePermission('admin:risk:rules'), validate(toggleRuleSchema), toggleRiskRule);

export default router;
