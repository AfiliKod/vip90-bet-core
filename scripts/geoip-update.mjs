#!/usr/bin/env node
/**
 * Downloads DB-IP's "IP to Country Lite" database (MMDB) for the geo-block's GeoIP fallback.
 *
 *   node scripts/geoip-update.mjs --out /var/lib/geoip/dbip-country-lite.mmdb
 *   node scripts/geoip-update.mjs --out ./geoip/country.mmdb --month 2026-12
 *
 * Point `GEOIP_DB_PATH` at the same file. The running server re-reads it when it changes (no restart).
 *
 * What it does: fetches `dbip-country-lite-<YYYY-MM>.mmdb.gz` for the current UTC month (the previous
 * month when the current one is not published yet, early in a month), unpacks it, checks that it opens
 * as a country database, writes it next to the target as a temporary file and renames it over the
 * target (atomic: the server never reads a half-written file), then prints the build date. Nothing is
 * replaced when any step fails; the exit code is non-zero.
 *
 * Data licence: CC BY 4.0, attribution "IP Geolocation by DB-IP" (https://db-ip.com). Operators who use
 * it show that attribution (see docs/product/14-compliance-policy.md).
 *
 * Monthly cron example (DB-IP publishes at the start of each month):
 *   17 4 3 * *  cd /path/to/install && node scripts/geoip-update.mjs --out /path/to/geoip/country.mmdb
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const DBIP_BASE_URL = 'https://download.db-ip.com/free';
const MAX_BYTES = 512 * 1024 * 1024;

export const monthOf = (date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
export function previousMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
export const dbipUrl = (month, base = DBIP_BASE_URL) => `${base}/dbip-country-lite-${month}.mmdb.gz`;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out.out = argv[++i];
    else if (a === '--month') out.month = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

async function download(url, fetchImpl) {
  const res = await fetchImpl(url, { redirect: 'follow' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} for ${url}`);
  const declared = Number(res.headers?.get?.('content-length') || 0);
  if (declared > MAX_BYTES) throw new Error(`download too large (${declared} bytes)`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error(`download too large (${buf.length} bytes)`);
  return buf;
}

const unpack = (buf) => (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf, { maxOutputLength: MAX_BYTES }) : buf);

/**
 * @param {object} opts
 * @param {string} opts.out — target file
 * @param {string} [opts.month] — YYYY-MM; default the current UTC month, falling back to the previous one
 * @param {typeof fetch} [opts.fetch]
 * @param {() => Date} [opts.now]
 * @param {string} [opts.baseUrl]
 * @returns {Promise<{ out: string, month: string, url: string, buildDate: string|null, databaseType: string, bytes: number }>}
 */
export async function updateGeoIpDatabase({ out, month, fetch: fetchImpl = globalThis.fetch, now = () => new Date(), baseUrl = DBIP_BASE_URL } = {}) {
  if (!out) throw new Error('--out <path> is required');
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('--month must be YYYY-MM');
  const { openMmdb } = await import('../server/src/compliance/geo/geoipLookup.js');

  const months = month ? [month] : [monthOf(now()), previousMonth(monthOf(now()))];
  let raw = null;
  let used = null;
  for (const m of months) {
    raw = await download(dbipUrl(m, baseUrl), fetchImpl);
    if (raw) { used = m; break; }
  }
  if (!raw) throw new Error(`no database published for ${months.join(' or ')}`);

  const mmdb = unpack(raw);
  const reader = openMmdb(mmdb); // throws when it does not open or is not a country database
  const built = reader.metadata.buildEpoch;
  const buildDate = built instanceof Date && !Number.isNaN(built.getTime()) ? built.toISOString().slice(0, 10) : null;

  const target = path.resolve(out);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const fh = await fs.open(tmp, 'wx', 0o644);
    try {
      await fh.writeFile(mmdb);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
  return { out: target, month: used, url: dbipUrl(used, baseUrl), buildDate, databaseType: reader.metadata.databaseType, bytes: mmdb.length };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const log = deps.log ?? console;
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    log.error(`geoip-update: ${e.message}`);
    return 2;
  }
  if (args.help || !args.out) {
    (args.help ? log.log : log.error)('Usage: node scripts/geoip-update.mjs --out <file.mmdb> [--month YYYY-MM]');
    return args.help ? 0 : 2;
  }
  try {
    const r = await updateGeoIpDatabase({ out: args.out, month: args.month, ...deps });
    log.log(`geoip-update: ${r.databaseType} ${r.month} written to ${r.out} (${r.bytes} bytes), build date ${r.buildDate ?? 'unknown'}`);
    log.log('geoip-update: IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0');
    return 0;
  } catch (e) {
    log.error(`geoip-update: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().then((code) => { process.exitCode = code; });
}
