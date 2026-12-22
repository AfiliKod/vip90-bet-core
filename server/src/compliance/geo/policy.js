/**
 * Geo-block decisions (pure: Node built-ins and ../rules.js only).
 *
 * What is blocked comes from the compliance policy (T2.3: platform → jurisdiction → operator, strictest
 * wins): the countries are the policy's `blockedCountries`, the rest is `rules.geoBlock` (mode, ISO
 * 3166-2 regions, what an unknown country or region means). Where the request comes from is read here:
 * Cloudflare's `CF-IPCountry` / `cf-region-code` headers when the platform trusts them (./trust.js), else
 * the local GeoIP database (./geoipLookup.js; `GEOIP_DB_PATH`, unknown when unset).
 *
 * Actions:
 *   gated  — `register` (a new account), `deposit` (money in, and the attestations that allow it),
 *            `play` (opening or topping up a session, launching a game), `bet`;
 *   exempt — `login`, `withdraw`, `close`, `dispute`, `exit`: never blocked, whatever the country, so a
 *            player in (or travelling to) a blocked jurisdiction can always take their money out. Login
 *            stays open because a withdrawal or a session close needs a signed-in player.
 */
import net from 'node:net';
import { REASONS } from '../rules.js';

export const GATED_ACTIONS = Object.freeze(['register', 'deposit', 'play', 'bet']);
export const EXEMPT_ACTIONS = Object.freeze(['login', 'withdraw', 'close', 'dispute', 'exit']);

const COUNTRY_RE = /^[A-Z]{2}$/;
const REGION_RE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

/** Cloudflare's special CF-IPCountry values: XX = no country data, T1 = Tor exit. Both are "unknown". */
export function normaliseCountry(raw) {
  const c = String(raw ?? '').trim().toUpperCase();
  if (!COUNTRY_RE.test(c) || c === 'XX' || c === 'T1') return null;
  return c;
}

export function normaliseRegion(country, raw) {
  const r = String(raw ?? '').trim().toUpperCase();
  if (!country || !r) return null;
  const code = r.includes('-') ? r : `${country}-${r}`;
  return REGION_RE.test(code) && code.startsWith(`${country}-`) ? code : null;
}

const normaliseIp = (ip) => {
  const s = String(ip || '').trim();
  const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  return m ? m[1] : s;
};

/**
 * Comma-separated IP / CIDR list → `net.BlockList` (null when empty). Throws on a malformed entry.
 * @param {string} raw
 */
export function parseTrustedProxyCidrs(raw) {
  const list = new net.BlockList();
  let count = 0;
  for (const part of String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [addr, prefix] = part.split('/');
    const type = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    if (!type) throw new Error(`trusted proxy list: invalid entry ${part}`);
    if (prefix === undefined) list.addAddress(addr, type);
    else {
      const p = Number(prefix);
      if (!Number.isInteger(p) || p < 0 || p > (type === 'ipv4' ? 32 : 128)) throw new Error(`trusted proxy list: invalid prefix in ${part}`);
      list.addSubnet(addr, p, type);
    }
    count++;
  }
  return count ? list : null;
}

/**
 * Whether the request's country headers may be believed: the platform trusts them and, when a trusted
 * proxy list is set, the direct TCP peer of the Node process is on it.
 * @param {object} req
 * @param {{ trustCountryHeader: boolean, trustedProxies: net.BlockList|null }} trust
 */
export function headersTrusted(req, trust) {
  if (!trust?.trustCountryHeader) return false;
  if (!trust.trustedProxies) return true;
  const peer = normaliseIp(req?.socket?.remoteAddress);
  const type = net.isIPv4(peer) ? 'ipv4' : net.isIPv6(peer) ? 'ipv6' : null;
  return Boolean(type && trust.trustedProxies.check(peer, type));
}

/**
 * Where the request comes from.
 * @returns {Promise<{ country: string|null, region: string|null, source: string, headerIgnored: boolean }>}
 */
export async function resolveLocation(req, trust, lookup) {
  const headers = req?.headers || {};
  const hasHeader = typeof headers['cf-ipcountry'] === 'string' && headers['cf-ipcountry'] !== '';
  const trusted = headersTrusted(req, trust);
  if (trusted && hasHeader) {
    const country = normaliseCountry(headers['cf-ipcountry']);
    // cf-region-code needs Cloudflare's "Add visitor location headers" managed transform.
    return { country, region: normaliseRegion(country, headers['cf-region-code']), source: 'cf-header', headerIgnored: false };
  }
  if (lookup) {
    try {
      const out = await lookup.lookup(normaliseIp(req?.ip || req?.socket?.remoteAddress));
      const country = normaliseCountry(out?.country);
      if (country) return { country, region: normaliseRegion(country, out?.region), source: lookup.name || 'geoip', headerIgnored: hasHeader && !trusted };
    } catch { /* unknown */ }
  }
  return { country: null, region: null, source: 'none', headerIgnored: hasHeader && !trusted };
}

/** The geo-block a merged policy asks for, with the fail-closed defaults (unset unknown → deny). */
export function effectiveGeoBlock(rules) {
  const g = rules?.geoBlock || {};
  const regions = new Set(g.blockedRegions || []);
  return {
    mode: g.mode || 'off',
    blockedCountries: new Set(rules?.blockedCountries || []),
    blockedRegions: regions,
    regionCountries: new Set([...regions].map((r) => r.slice(0, 2))),
    unknownCountry: g.unknownCountry || 'deny',
    unknownRegion: g.unknownRegion || 'deny',
  };
}

/**
 * @param {object} input
 * @param {string} input.action — one of GATED_ACTIONS or EXEMPT_ACTIONS
 * @param {{ country: string|null, region: string|null }} input.location
 * @param {ReturnType<typeof effectiveGeoBlock>} input.geo
 * @returns {{ allow: boolean, reason: string|null, rule: string|null, flags: string[] }}
 *   the decision as if the mode were `enforce`; the caller applies the mode
 */
export function decideGeo({ action, location, geo }) {
  if (EXEMPT_ACTIONS.includes(action)) return { allow: true, reason: null, rule: null, flags: ['EXEMPT_ACTION'] };
  if (!GATED_ACTIONS.includes(action)) throw new Error(`unknown geo-block action ${action}`);
  const { country, region } = location;
  if (!country) {
    return geo.unknownCountry === 'deny'
      ? { allow: false, reason: REASONS.COUNTRY_UNKNOWN, rule: 'geoBlock.unknownCountry', flags: [] }
      : { allow: true, reason: null, rule: null, flags: ['COUNTRY_UNKNOWN'] };
  }
  if (geo.blockedCountries.has(country)) return { allow: false, reason: REASONS.COUNTRY_BLOCKED, rule: 'blockedCountries', flags: [] };
  if (geo.regionCountries.has(country)) {
    if (!region) {
      if (geo.unknownRegion === 'deny') return { allow: false, reason: REASONS.REGION_UNKNOWN, rule: 'geoBlock.unknownRegion', flags: [] };
      return { allow: true, reason: null, rule: null, flags: ['REGION_UNKNOWN'] };
    }
    if (geo.blockedRegions.has(region)) return { allow: false, reason: REASONS.REGION_BLOCKED, rule: 'geoBlock.blockedRegions', flags: [] };
  }
  return { allow: true, reason: null, rule: null, flags: [] };
}
