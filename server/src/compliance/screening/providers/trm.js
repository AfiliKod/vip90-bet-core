/**
 * TRM Labs address screening adapter (screening setting `provider: trm`).
 *
 *   POST {base}/public/v2/screening/addresses, HTTP Basic auth (the API key as user name and password)
 *   body: [{ address, chain, accountExternalId }]
 *   → [{ address, chain, externalId, addressRiskIndicators: [{ category, categoryRiskScoreLevelLabel,
 *        riskType: 'OWNERSHIP'|'COUNTERPARTY', ... }], entities: [{ category, entity, riskScoreLevelLabel }] }]
 *
 * Mapping (a starting point, to be set with the compliance officer):
 *   - a sanctions category, or a `Severe` ownership indicator or entity → blocked;
 *   - a `High` ownership indicator or entity, or a `Severe` counterparty indicator → review;
 *   - anything else → clear.
 *
 * CONFIRM BEFORE GO-LIVE (against TRM's current API reference and a sandbox key):
 *   - the endpoint path and the Basic-auth scheme;
 *   - the `chain` name for EVM addresses (the `chain` setting, default `arbitrum`) and `tron` for TRON;
 *   - the label values (`Severe`, `High`, …) and the `riskType` values;
 *   - that `externalId` echoes `accountExternalId` (used as the provider reference).
 */
import { randomUUID } from 'node:crypto';
import { requestJson, badShape } from './http.js';

const SANCTIONS = /sanction/i;
const label = (v) => String(v ?? '').toLowerCase();

/** @param {{ apiKey: string, baseUrl: string, timeoutMs: number, chain: string }} cfg */
export function createTrmProvider(cfg, { fetch: fetchImpl = globalThis.fetch, newRef = randomUUID } = {}) {
  const name = 'trm';
  return {
    name,
    async screen(address, { kind = 'evm' } = {}) {
      const ref = newRef();
      const auth = Buffer.from(`${cfg.apiKey}:${cfg.apiKey}`).toString('base64');
      const { body } = await requestJson({
        provider: name, fetch: fetchImpl, timeoutMs: cfg.timeoutMs, method: 'POST',
        url: `${cfg.baseUrl.replace(/\/$/, '')}/public/v2/screening/addresses`,
        headers: { Authorization: `Basic ${auth}` },
        body: [{ address, chain: kind === 'tron' ? 'tron' : cfg.chain, accountExternalId: ref }],
      });
      if (!Array.isArray(body) || body.length !== 1 || typeof body[0] !== 'object' || body[0] === null) {
        throw badShape(name, 'expected an array with one result');
      }
      const row = body[0];
      if (!Array.isArray(row.addressRiskIndicators) || !Array.isArray(row.entities)) {
        throw badShape(name, 'addressRiskIndicators / entities missing');
      }
      const reasons = new Set();
      let blocked = false;
      let review = false;
      for (const ind of row.addressRiskIndicators) {
        const lvl = label(ind?.categoryRiskScoreLevelLabel);
        const ownership = String(ind?.riskType ?? '').toUpperCase() === 'OWNERSHIP';
        if (SANCTIONS.test(String(ind?.category ?? '')) && (ownership || lvl === 'severe')) { blocked = true; reasons.add('TRM_SANCTIONS'); }
        if (ownership && lvl === 'severe') { blocked = true; reasons.add('TRM_OWNERSHIP_SEVERE'); }
        if (ownership && lvl === 'high') { review = true; reasons.add('TRM_OWNERSHIP_HIGH'); }
        if (!ownership && lvl === 'severe') { review = true; reasons.add('TRM_COUNTERPARTY_SEVERE'); }
      }
      for (const ent of row.entities) {
        const lvl = label(ent?.riskScoreLevelLabel);
        if (SANCTIONS.test(String(ent?.category ?? ''))) { blocked = true; reasons.add('TRM_SANCTIONS'); }
        if (lvl === 'severe') { blocked = true; reasons.add('TRM_ENTITY_SEVERE'); }
        if (lvl === 'high') { review = true; reasons.add('TRM_ENTITY_HIGH'); }
      }
      const decision = blocked ? 'blocked' : review ? 'review' : 'clear';
      return { decision, reasons: [...reasons], providerRef: String(row.externalId ?? ref) };
    },
  };
}
