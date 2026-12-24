import {
  runComprehensiveHealthCheck,
  getServiceHealthSummary,
  getOperationalMetrics,
  getSystemInfo,
  getDatabaseHealth,
} from '../services/health.js';
import { secretPosture } from '../config/secretPolicy.js';

/**
 * GET /api/admin/health
 * Comprehensive health check for admin dashboard
 */
export async function getHealthOverview(req, res, next) {
  try {
    const health = await runComprehensiveHealthCheck();
    // Secret posture (names and sources only, never values): break-glass and production env warnings show here.
    let secrets;
    try { secrets = secretPosture(process.env); } catch (e) { secrets = { error: e?.message || String(e) }; }
    res.json({ ...health, secrets });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/admin/health/services
 * Service health summary
 */
export async function getServiceHealth(req, res, next) {
  try {
    const services = getServiceHealthSummary();
    res.json({ services });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/admin/health/system
 * System information
 */
export async function getSystemHealth(req, res, next) {
  try {
    const system = getSystemInfo();
    const database = await getDatabaseHealth();
    res.json({ system, database });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/admin/health/metrics
 * Operational metrics
 */
export async function getMetrics(req, res, next) {
  try {
    const metrics = getOperationalMetrics();
    res.json({ metrics });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/admin/health/check
 * Force run health check
 */
export async function forceHealthCheck(req, res, next) {
  try {
    const health = await runComprehensiveHealthCheck();
    res.json(health);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/admin/health/risk
 * Risk engine counters (staff only; was public /api/health/risk)
 */
export async function getRiskStatsHandler(req, res, next) {
  try {
    const { getRiskStats } = await import('../services/riskEngine.js');
    res.set('Cache-Control', 'no-store');
    res.json(await getRiskStats());
  } catch (e) { next(e); }
}
