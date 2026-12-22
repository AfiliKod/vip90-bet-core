/**
 * Local GeoIP lookup: the adapter interface, a stub and an MMDB country database adapter.
 *
 * Interface: `{ name: string, lookup(ip: string): Promise<{ country: string|null, region?: string|null }> }`
 * (`country` ISO 3166-1 alpha-2, `region` ISO 3166-2 such as `UA-43`, upper case, null when unknown).
 *
 * The geo-block asks it only when no trusted proxy header gives the country (the platform does not trust
 * the country header, the request did not come through a trusted proxy, or the header is missing). The
 * address it gets is `req.ip`, i.e. what Express's `trust proxy` setting (`TRUST_PROXY`) accepts from
 * `X-Forwarded-For`; the raw header is never read here.
 *
 * Database: `GEOIP_DB_PATH` names a local MMDB country database, for example DB-IP's "IP to Country
 * Lite" (CC BY 4.0, "IP Geolocation by DB-IP", https://db-ip.com), which `scripts/geoip-update.mjs`
 * downloads. Unset: the stub below answers "unknown" for every address (the policy's
 * `geoBlock.unknownCountry` applies). No database ships with CORE.
 *
 * The file is re-read when its modification time or size changes (checked at most every
 * `checkIntervalMs`), so a monthly update needs no restart. A file that is missing or does not open
 * keeps the previously loaded database (or "unknown" when there is none) and is logged.
 *
 * Behind a CDN `req.ip` is the CDN's edge address unless `TRUST_PROXY` covers the CDN hop: the CDN's own
 * country header is the right source there.
 */
import { promises as fsPromises } from 'node:fs';
import { Reader } from 'mmdb-lib';

export const nullLookup = Object.freeze({
  name: 'none',
  async lookup() { return { country: null, region: null }; },
  status() { return { configured: false, loaded: false }; },
});

const DEFAULT_CHECK_INTERVAL_MS = 60_000;

/** The country code of an MMDB record (GeoIP2/GeoLite2/DB-IP country layout). */
export function countryOfRecord(rec) {
  const code = rec?.country?.iso_code ?? rec?.registered_country?.iso_code ?? null;
  return typeof code === 'string' ? code.toUpperCase() : null;
}

/**
 * Opens an MMDB buffer and checks it is a country database a lookup can use.
 * @param {Buffer} buf
 * @returns {Reader}
 */
export function openMmdb(buf) {
  const reader = new Reader(buf);
  const type = String(reader.metadata?.databaseType || '');
  if (!/country/i.test(type)) throw new Error(`not a country database (database_type ${type || 'missing'})`);
  return reader;
}

/**
 * MMDB-backed lookup, reloaded when the file changes.
 * @param {object} opts
 * @param {string} opts.path
 * @param {number} [opts.checkIntervalMs] — how often the file's mtime is checked (0: every lookup)
 * @param {{ stat: Function, readFile: Function }} [opts.fs]
 * @param {() => number} [opts.now]
 * @param {{ info?: Function, warn: Function, error: Function }} [opts.log]
 */
export function createMmdbLookup({
  path,
  checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
  fs = fsPromises,
  now = () => Date.now(),
  log = console,
} = {}) {
  if (!path) throw new Error('createMmdbLookup: path is required');
  let reader = null;
  let loadedSig = null;
  let lastCheck = -Infinity;
  let lastError = null;
  let pending = null;

  async function refresh() {
    let st;
    try {
      st = await fs.stat(path);
    } catch (e) {
      const msg = `cannot read ${e?.code || 'file'}`;
      if (lastError !== msg) log.warn(`[geoip] the GeoIP database is unavailable (${msg}); ${reader ? 'keeping the loaded one' : 'countries are unknown'}`);
      lastError = msg;
      return;
    }
    const sig = `${Number(st.mtimeMs)}:${Number(st.size)}`;
    if (sig === loadedSig) return;
    try {
      const next = openMmdb(await fs.readFile(path));
      reader = next;
      loadedSig = sig;
      lastError = null;
      const built = next.metadata.buildEpoch instanceof Date && !Number.isNaN(next.metadata.buildEpoch.getTime())
        ? next.metadata.buildEpoch.toISOString().slice(0, 10) : 'unknown';
      log.info?.(`[geoip] loaded ${next.metadata.databaseType} (built ${built})`);
    } catch (e) {
      // Remember the signature so a broken file is not re-parsed on every check; a later write changes it.
      loadedSig = sig;
      const msg = `does not open: ${e?.message || e}`;
      if (lastError !== msg) log.error(`[geoip] the GeoIP database ${msg}; ${reader ? 'keeping the loaded one' : 'countries are unknown'}`);
      lastError = msg;
    }
  }

  async function ensureFresh() {
    if (now() - lastCheck < checkIntervalMs) return;
    lastCheck = now();
    pending ??= refresh().finally(() => { pending = null; });
    await pending;
  }

  return {
    name: 'geoip',
    async lookup(ip) {
      await ensureFresh();
      if (!reader || !ip) return { country: null, region: null };
      let rec = null;
      try {
        rec = reader.get(String(ip));
      } catch {
        return { country: null, region: null }; // not an IP address
      }
      return { country: countryOfRecord(rec), region: null };
    },
    /** Platform view: whether a database is loaded and when it was built (never the path). */
    status() {
      const built = reader?.metadata?.buildEpoch;
      return {
        configured: true,
        loaded: Boolean(reader),
        databaseType: reader?.metadata?.databaseType ?? null,
        buildDate: built instanceof Date && !Number.isNaN(built.getTime()) ? built.toISOString().slice(0, 10) : null,
        error: lastError,
      };
    },
    /** Tests and the platform view: check the file now. */
    async reload() {
      lastCheck = now();
      await refresh();
    },
  };
}

/**
 * The lookup for this process: an MMDB lookup when `GEOIP_DB_PATH` is set, else the stub.
 * @param {{ env?: Record<string, string|undefined> }} [opts]
 */
export function createGeoIpLookup({ env = process.env, ...rest } = {}) {
  const path = String(env.GEOIP_DB_PATH || '').trim();
  return path ? createMmdbLookup({ path, ...rest }) : nullLookup;
}
