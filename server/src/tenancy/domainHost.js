/**
 * The one shape of `Domain.host`: a bare, lower-case host name, without scheme, port, path or trailing dot.
 *
 * Tenant resolution matches `req.hostname` (`middleware/tenantHost.js`), which never carries a port, so a stored
 * `shop.example:8443` could never resolve a tenant. Writers normalise what is harmless (scheme, path, case,
 * surrounding spaces, trailing dot) and refuse a port with a clear `400 DOMAIN_HOST_PORT` instead of storing a
 * row that silently never matches. `0020_domain_host_normalise` brings existing rows to the same shape.
 */
import { createError } from '../middleware/error.js';

/** A bare DNS host name (labels of letters, digits and inner hyphens) or a dotted IPv4 address. */
export const DOMAIN_HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Splits a host value into its normalised host name and the port it carried, without judging either.
 * @param {string} input — `shop.example`, `Shop.Example:8443`, `https://shop.example/path`, …
 * @returns {{ host: string, port: string|null }}
 */
export function splitDomainHost(input) {
  let value = String(input ?? '').trim().toLowerCase();
  let port = null;
  if (value.includes('://')) {
    let url;
    try {
      url = new URL(value);
    } catch {
      return { host: value, port: null };
    }
    // `new URL` drops a port equal to the scheme's default (https:443, http:80).
    port = url.port || null;
    value = url.hostname;
  } else {
    value = value.split(/[/?#]/, 1)[0];
    const m = /^(.*):(\d*)$/.exec(value);
    if (m) {
      value = m[1];
      port = m[2] || null;
    }
  }
  return { host: value.replace(/\.$/, ''), port };
}

/**
 * The stored form of a Domain host, or a `400` error the API returns as is.
 * @param {string} input
 * @returns {string}
 * @throws {Error} `400 DOMAIN_HOST_PORT` when the value names a port, `400 DOMAIN_HOST_INVALID` otherwise
 */
export function normaliseDomainHost(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw createError(400, 'DOMAIN_HOST_INVALID', 'DOMAIN_HOST_INVALID: a domain host name is required');
  }
  const { host, port } = splitDomainHost(input);
  if (port) {
    throw createError(400, 'DOMAIN_HOST_PORT',
      `DOMAIN_HOST_PORT: a domain host must not carry a port (got "${host}:${port}"); tenants are resolved by host name only, so store "${host}" and route the port in the reverse proxy`);
  }
  if (!DOMAIN_HOST_RE.test(host)) {
    throw createError(400, 'DOMAIN_HOST_INVALID', `DOMAIN_HOST_INVALID: "${String(input).trim()}" is not a host name`);
  }
  return host;
}
