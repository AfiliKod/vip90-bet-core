/**
 * Elliptic AML API adapter (screening setting `provider: elliptic`): synchronous wallet screening.
 *
 *   POST {base}/v2/wallet/synchronous
 *   body: { subject: { asset: 'holistic', blockchain: 'holistic', type: 'address', hash: <address> },
 *           type: 'wallet_exposure', customer_reference: <ref> }
 *   headers: x-access-key: <key>, x-access-timestamp: <ms>, x-access-sign: base64(HMAC-SHA256(
 *            base64decode(<secret>), timestamp + METHOD + path + body))
 *   → { id, risk_score: number (0–10) | null, error: null | { message }, ... }
 *
 * Mapping: risk_score ≥ the `ellipticBlockScore` setting (default 8) → blocked,
 * ≥ `ellipticReviewScore` (default 5) → review, lower or `null` (no exposure) → clear.
 * The thresholds are starting points, to be set with the compliance officer and Elliptic's risk rules.
 *
 * CONFIRM BEFORE GO-LIVE (against Elliptic's current API reference and a sandbox key):
 *   - the path, the `subject` fields (`holistic` screening vs a named blockchain/asset for Arbitrum),
 *     and the request-signing recipe (the signed string and the secret encoding);
 *   - that `risk_score: null` means "no risky exposure found" and not "not screened";
 *   - the shape of `error` (a non-null `error` is refused here, fail closed).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { requestJson, badShape } from './http.js';

const PATH = '/v2/wallet/synchronous';

/** The request signature (exported for tests). */
export function ellipticSignature(secret, timestamp, method, path, body) {
  return createHmac('sha256', Buffer.from(secret, 'base64'))
    .update(`${timestamp}${method.toUpperCase()}${path.toLowerCase()}${body}`)
    .digest('base64');
}

/**
 * @param {{ apiKey: string, apiSecret: string, baseUrl: string, timeoutMs: number,
 *   ellipticReviewScore: number, ellipticBlockScore: number }} cfg
 */
export function createEllipticProvider(cfg, { fetch: fetchImpl = globalThis.fetch, newRef = randomUUID, nowMs = () => Date.now() } = {}) {
  const name = 'elliptic';
  return {
    name,
    async screen(address) {
      const ref = newRef();
      const body = JSON.stringify({
        subject: { asset: 'holistic', blockchain: 'holistic', type: 'address', hash: address },
        type: 'wallet_exposure',
        customer_reference: ref,
      });
      const timestamp = String(nowMs());
      const { body: out } = await requestJson({
        provider: name, fetch: fetchImpl, timeoutMs: cfg.timeoutMs, method: 'POST',
        url: `${cfg.baseUrl.replace(/\/$/, '')}${PATH}`,
        headers: {
          'x-access-key': cfg.apiKey,
          'x-access-timestamp': timestamp,
          'x-access-sign': ellipticSignature(cfg.apiSecret, timestamp, 'POST', PATH, body),
        },
        body,
      });
      if (!out || typeof out !== 'object') throw badShape(name, 'empty body');
      if (out.error) throw badShape(name, 'the answer carries an error');
      if (!Object.hasOwn(out, 'risk_score')) throw badShape(name, 'risk_score missing');
      const score = out.risk_score;
      if (score !== null && (typeof score !== 'number' || !Number.isFinite(score))) throw badShape(name, 'risk_score is not a number');
      const n = score;
      let decision = 'clear';
      if (n !== null && n >= cfg.ellipticBlockScore) decision = 'blocked';
      else if (n !== null && n >= cfg.ellipticReviewScore) decision = 'review';
      const reasons = n === null ? ['ELLIPTIC_NO_EXPOSURE'] : [`ELLIPTIC_RISK_SCORE_${n}`];
      return { decision, reasons, providerRef: String(out.id ?? ref) };
    },
  };
}
