/**
 * Platform setting: whether the geo-block believes the request's country header.
 *
 * Whether a request can only reach the origin through Cloudflare is a fact about the platform's
 * infrastructure, not an operator's choice, so this is one platform-level setting (Setting rows with
 * `scope: 'platform'`, written through the platform API; the server environment is the fallback):
 *
 *   trustCountryHeader  `GEO_TRUST_CF_HEADER`      true | false (default false). Trust Cloudflare's
 *                       `CF-IPCountry` (and `cf-region-code`). Set it ONLY when the origin cannot be
 *                       reached except through Cloudflare (firewall to Cloudflare's ranges, authenticated
 *                       origin pulls or a tunnel): anyone who reaches the origin directly can send any
 *                       header.
 *   trustedProxyCidrs   `GEO_TRUSTED_PROXY_CIDRS`  optional IP/CIDR list: with it, the header is trusted
 *                       only when the direct TCP peer (the reverse proxy in front of Node) is on it.
 *
 * A malformed value throws (`GEO_CONFIG_INVALID`): the geo-block then refuses gated requests (fail closed).
 */
import Setting from '../../models/Setting.js';
import { createSecretSettingsStore } from '../../config/secretSettingsStore.js';
import { parseTrustedProxyCidrs } from './policy.js';

export const GEO_TRUST_FIELDS = Object.freeze([
  { name: 'trustCountryHeader', env: 'GEO_TRUST_CF_HEADER', scope: 'platform' },
  { name: 'trustedProxyCidrs', env: 'GEO_TRUSTED_PROXY_CIDRS', scope: 'platform' },
]);

/** Platform rows only: a tenant or brand row with the same key is never read. */
export function createGeoTrustStore({ env = process.env, ttlMs } = {}) {
  return createSecretSettingsStore({
    prefix: 'geo',
    scope: 'platform',
    fields: GEO_TRUST_FIELDS.map((f) => ({ ...f })),
    env,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
    load: async (keys) => {
      const rows = await Setting.find({ key: { $in: keys }, scope: 'platform', tenantId: null, brandId: null }).lean();
      return Object.fromEntries(rows.map((row) => [row.key, row.value]));
    },
    save: async (key, value, adminId) => {
      const filter = { key, scope: 'platform', tenantId: null, brandId: null };
      if (value == null) return Setting.deleteOne(filter);
      return Setting.updateOne(filter, { $set: { value, updatedBy: adminId ?? null } }, { upsert: true });
    },
  });
}

const geoConfigInvalid = (message) => Object.assign(new Error(message), { status: 503, code: 'GEO_CONFIG_INVALID' });

/**
 * Parsed trust settings from raw values.
 * @param {{ trustCountryHeader?: string, trustedProxyCidrs?: string }} raw
 * @returns {{ trustCountryHeader: boolean, trustedProxies: import('node:net').BlockList|null, trustedProxyCidrs: string }}
 */
export function parseGeoTrust(raw = {}) {
  const flag = String(raw.trustCountryHeader ?? '').trim().toLowerCase();
  if (flag && flag !== 'true' && flag !== 'false') throw geoConfigInvalid('GEO_TRUST_CF_HEADER must be true or false');
  const cidrs = String(raw.trustedProxyCidrs ?? '').trim();
  let trustedProxies;
  try {
    trustedProxies = parseTrustedProxyCidrs(cidrs);
  } catch (e) {
    throw geoConfigInvalid(`GEO_TRUSTED_PROXY_CIDRS: ${e.message}`);
  }
  return { trustCountryHeader: flag === 'true', trustedProxies, trustedProxyCidrs: cidrs };
}

let defaultStore = null;
const store = () => (defaultStore ??= createGeoTrustStore());

/** The platform's current trust settings (cached by the store, 30 s). */
export async function loadGeoTrust({ trustStore = store() } = {}) {
  return parseGeoTrust(await trustStore.getAll({ tenantId: null, brandId: null }));
}

/** Platform API view: the values and where they come from (`db`, `env`, `unset`). */
export async function geoTrustView({ trustStore = store() } = {}) {
  const view = await trustStore.getAdminView({ tenantId: null, brandId: null });
  const byKey = Object.fromEntries(view.map((f) => [f.key, f]));
  return {
    trustCountryHeader: String(byKey.trustCountryHeader?.value ?? '').toLowerCase() === 'true',
    trustCountryHeaderSource: byKey.trustCountryHeader?.source ?? 'unset',
    trustedProxyCidrs: byKey.trustedProxyCidrs?.value ?? '',
    trustedProxyCidrsSource: byKey.trustedProxyCidrs?.source ?? 'unset',
  };
}

/**
 * Writes the platform setting (validated first, so a bad value is never stored).
 * @param {{ trustCountryHeader: boolean, trustedProxyCidrs?: string }} input
 */
export async function writeGeoTrust({ trustCountryHeader, trustedProxyCidrs = '' }, { adminId = null, trustStore = store() } = {}) {
  const raw = { trustCountryHeader: trustCountryHeader ? 'true' : 'false', trustedProxyCidrs: String(trustedProxyCidrs || '').trim() };
  parseGeoTrust(raw);
  await trustStore.update(raw, { adminId, tenantId: null, brandId: null, scope: 'platform' });
  return geoTrustView({ trustStore });
}
