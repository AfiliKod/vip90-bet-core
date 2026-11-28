/**
 * Minimal mongodb:// URI helpers (no driver needed).
 */

/**
 * @param {string} uri
 * @returns {{ scheme: string, credentials: string|null, hosts: {hostname: string, port: string|null}[], hostPart: string, dbName: string, query: string }|null}
 */
export function parseMongoUri(uri) {
  const m = /^(mongodb(?:\+srv)?):\/\/([^/?]*)(?:\/([^?]*))?(\?.*)?$/.exec(String(uri ?? ''));
  if (!m) return null;
  const [, scheme, authority, rawDb = '', query = ''] = m;
  let credentials = null;
  let hostPart = authority;
  const at = authority.lastIndexOf('@');
  if (at !== -1) {
    credentials = authority.slice(0, at);
    hostPart = authority.slice(at + 1);
  }
  const rawHosts = hostPart ? hostPart.split(',') : [];
  if (rawHosts.some((entry) => !entry)) return null;
  const hosts = rawHosts.map((entry) => {
    const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
    if (v6) return { hostname: v6[1].toLowerCase(), port: v6[2] ?? null };
    const idx = entry.lastIndexOf(':');
    if (idx === -1) return { hostname: entry.toLowerCase(), port: null };
    return { hostname: entry.slice(0, idx).toLowerCase(), port: entry.slice(idx + 1) };
  });
  let dbName = rawDb;
  try { dbName = decodeURIComponent(rawDb); } catch { /* keep raw */ }
  return { scheme, credentials, hosts, hostPart, dbName, query };
}

/** Same server and options, another database name. */
export function withDbName(uri, dbName) {
  const p = parseMongoUri(uri);
  if (!p) throw new Error(`Cannot parse MongoDB URI`);
  const auth = p.credentials ? `${p.credentials}@` : '';
  return `${p.scheme}://${auth}${p.hostPart}/${encodeURIComponent(dbName)}${p.query}`;
}

/** Server-level URI without a database (mongorestore treats a URI database as a filter). */
export function serverUri(uri) {
  const p = parseMongoUri(uri);
  if (!p) throw new Error(`Cannot parse MongoDB URI`);
  const auth = p.credentials ? `${p.credentials}@` : '';
  return `${p.scheme}://${auth}${p.hostPart}/${p.query}`;
}

export function dbNameOf(uri) {
  return parseMongoUri(uri)?.dbName ?? '';
}
