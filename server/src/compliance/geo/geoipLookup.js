/**
 * Local GeoIP lookup — the adapter interface and a stub.
 *
 * Interface: `{ name: string, lookup(ip: string): Promise<{ country: string|null, region?: string|null }> }`
 * (`country` ISO 3166-1 alpha-2, `region` ISO 3166-2 such as `UA-43`, upper case, null when unknown).
 *
 * The geo-block asks it only when no trusted proxy header gives the country (the platform does not trust
 * the country header, or the request did not come through a trusted proxy). No GeoIP database or reader
 * ships with CORE (no dependency): this stub answers "unknown" for every address, so the policy's
 * `geoBlock.unknownCountry` applies (deny unless a level says allow).
 *
 * To add a local database (an MMDB country database, for example), implement `lookup` with a reader of
 * your choice in a new adapter and return it from `createGeoIpLookup`, and keep the database updated.
 * Behind a CDN `req.ip` is the CDN's edge address, not the player's: the CDN's own country header is the
 * right source there.
 */

export const nullLookup = Object.freeze({
  name: 'none',
  async lookup() { return { country: null, region: null }; },
});

export function createGeoIpLookup() {
  return nullLookup;
}
