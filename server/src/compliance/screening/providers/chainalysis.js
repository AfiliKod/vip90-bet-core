/**
 * Chainalysis adapters. Two products, chosen by the screening setting `provider`:
 *
 * - `chainalysis-sanctions` — the Sanctions Screening API (sanctions designations only):
 *     GET {base}/api/v1/address/{address}, header `X-API-Key: <key>`
 *     → `{ identifications: [{ category, name, description, url }] }`, empty when the address is not listed.
 * - `chainalysis-risk` — the Address Screening (KYT entity) API, risk-rated:
 *     POST {base}/api/risk/v2/entities `{ address }`, then GET {base}/api/risk/v2/entities/{address},
 *     header `Token: <key>` → `{ address, risk: 'Severe'|'High'|'Medium'|'Low', riskReason,
 *     addressIdentifications: [{ category, ... }], status, ... }`.
 *
 * CONFIRM BEFORE GO-LIVE (against the vendor's current API reference and a sandbox key):
 *   - base URLs, paths and auth header names above (`X-API-Key` vs `Token`);
 *   - whether the address must be checksummed or lower case;
 *   - the `risk` labels and the `status` values (`COMPLETE` assumed; anything else is treated as
 *     not ready and refused, fail closed);
 *   - the mapping below (Severe → blocked, High → review) with the compliance officer;
 *   - which identification categories mean sanctions (`sanctions` assumed, case-insensitive).
 */
import { requestJson, badShape } from './http.js';

const SANCTIONS = /sanction/i;

/** @param {{ apiKey: string, baseUrl: string, timeoutMs: number }} cfg */
export function createChainalysisSanctionsProvider(cfg, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const name = 'chainalysis-sanctions';
  return {
    name,
    async screen(address) {
      const { body } = await requestJson({
        provider: name, fetch: fetchImpl, timeoutMs: cfg.timeoutMs,
        url: `${cfg.baseUrl.replace(/\/$/, '')}/api/v1/address/${encodeURIComponent(address)}`,
        headers: { 'X-API-Key': cfg.apiKey },
      });
      if (!body || !Array.isArray(body.identifications)) throw badShape(name, 'identifications is not an array');
      if (body.identifications.length === 0) return { decision: 'clear', reasons: [], providerRef: null };
      const reasons = body.identifications.map((i) => `CHAINALYSIS_${String(i?.category || 'IDENTIFIED').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`);
      return { decision: 'blocked', reasons: [...new Set(reasons)], providerRef: null };
    },
  };
}

const RISK_DECISION = Object.freeze({ severe: 'blocked', high: 'review', medium: 'clear', low: 'clear' });

/** @param {{ apiKey: string, baseUrl: string, timeoutMs: number }} cfg */
export function createChainalysisRiskProvider(cfg, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const name = 'chainalysis-risk';
  const base = () => `${cfg.baseUrl.replace(/\/$/, '')}/api/risk/v2/entities`;
  const headers = () => ({ Token: cfg.apiKey });
  return {
    name,
    async screen(address) {
      // Register the address, then read its assessment.
      await requestJson({ provider: name, fetch: fetchImpl, timeoutMs: cfg.timeoutMs, url: base(), method: 'POST', headers: headers(), body: { address } });
      const { body } = await requestJson({
        provider: name, fetch: fetchImpl, timeoutMs: cfg.timeoutMs,
        url: `${base()}/${encodeURIComponent(address)}`, headers: headers(),
      });
      if (!body || typeof body !== 'object') throw badShape(name, 'empty body');
      if (body.status !== undefined && String(body.status).toUpperCase() !== 'COMPLETE') {
        throw badShape(name, `assessment status ${body.status}`);
      }
      const risk = String(body.risk ?? '').toLowerCase();
      if (!Object.hasOwn(RISK_DECISION, risk)) throw badShape(name, 'unknown risk rating');
      const identifications = Array.isArray(body.addressIdentifications) ? body.addressIdentifications : [];
      const sanctioned = identifications.some((i) => SANCTIONS.test(String(i?.category ?? '')));
      const decision = sanctioned ? 'blocked' : RISK_DECISION[risk];
      const reasons = [`CHAINALYSIS_RISK_${risk.toUpperCase()}`];
      if (sanctioned) reasons.push('CHAINALYSIS_SANCTIONS');
      return { decision, reasons, providerRef: null };
    },
  };
}
