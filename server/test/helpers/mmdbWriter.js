/**
 * A tiny MaxMind DB (MMDB v2) writer for tests: synthetic country data only, never a real database.
 *
 *   buildCountryMmdb([{ cidr: '203.0.113.0/24', country: 'DE' }, { cidr: '2001:db8::/32', country: 'FR' }])
 *
 * Produces an IPv6 tree (IPv4 networks sit at ::a.b.c.d, as in real country databases), 24-bit records,
 * GeoIP2-Country-shaped records (`{ country: { iso_code } }`). Networks must not overlap.
 */
import net from 'node:net';

// ── data section encoding ────────────────────────────────────────────────
function control(type, size) {
  const head = [];
  let first;
  let extra = [];
  if (size < 29) first = size;
  else if (size < 285) { first = 29; extra = [size - 29]; }
  else if (size < 65821) { first = 30; const v = size - 285; extra = [v >> 8, v & 0xff]; }
  else { first = 31; const v = size - 65821; extra = [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]; }
  if (type <= 7) head.push((type << 5) | first);
  else head.push(first, type - 7);
  return Buffer.from([...head, ...extra]);
}

const uintBytes = (n) => {
  const out = [];
  let v = BigInt(n);
  while (v > 0n) { out.unshift(Number(v & 0xffn)); v >>= 8n; }
  return Buffer.from(out);
};

export function encode(value) {
  if (typeof value === 'string') {
    const b = Buffer.from(value, 'utf8');
    return Buffer.concat([control(2, b.length), b]);
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    // uint32 (type 6) is enough for every number a test needs; bigger → uint64 (type 9)
    const b = uintBytes(value);
    return Buffer.concat([control(BigInt(value) > 0xffffffffn ? 9 : 6, b.length), b]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([control(11, value.length), ...value.map(encode)]);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    return Buffer.concat([control(7, entries.length), ...entries.flatMap(([k, v]) => [encode(k), encode(v)])]);
  }
  throw new Error(`mmdbWriter: cannot encode ${typeof value}`);
}

// ── search tree ──────────────────────────────────────────────────────────
function networkBits(cidr) {
  const [addr, prefixRaw] = cidr.split('/');
  let bytes;
  let prefix = Number(prefixRaw);
  if (net.isIPv4(addr)) {
    bytes = [...new Array(12).fill(0), ...addr.split('.').map(Number)];
    prefix += 96;
  } else if (net.isIPv6(addr)) {
    const [head, tail = ''] = addr.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = addr.includes('::') ? [...h, ...new Array(8 - h.length - t.length).fill('0'), ...t] : h;
    bytes = groups.flatMap((g) => { const n = parseInt(g || '0', 16); return [n >> 8, n & 0xff]; });
  } else {
    throw new Error(`mmdbWriter: bad network ${cidr}`);
  }
  const bits = [];
  for (let i = 0; i < prefix; i++) bits.push((bytes[i >> 3] >> (7 - (i & 7))) & 1);
  return bits;
}

/**
 * @param {Array<{ cidr: string, country?: string, record?: object }>} networks
 * @param {{ databaseType?: string, buildEpoch?: number }} [meta]
 * @returns {Buffer}
 */
export function buildCountryMmdb(networks, { databaseType = 'DBIP-Country-Lite', buildEpoch = 1_767_225_600 } = {}) {
  const root = { children: [null, null] };
  const records = [];
  for (const n of networks) {
    const bits = networkBits(n.cidr);
    if (!bits.length) throw new Error('mmdbWriter: a /0 network is not supported');
    const leaf = { data: records.length };
    records.push(n.record ?? { country: { iso_code: n.country } });
    let node = root;
    for (let i = 0; i < bits.length - 1; i++) {
      const b = bits[i];
      if (node.children[b]?.data !== undefined) throw new Error(`mmdbWriter: ${n.cidr} overlaps another network`);
      node.children[b] ??= { children: [null, null] };
      node = node.children[b];
    }
    if (node.children[bits.at(-1)]) throw new Error(`mmdbWriter: ${n.cidr} overlaps another network`);
    node.children[bits.at(-1)] = leaf;
  }

  // Number the internal nodes (pre-order) and encode the data section.
  const nodes = [];
  const number = (node) => { node.id = nodes.length; nodes.push(node); for (const c of node.children) if (c?.children) number(c); };
  number(root);
  const nodeCount = nodes.length;
  const dataParts = records.map(encode);
  const offsets = [];
  let pos = 0;
  for (const part of dataParts) { offsets.push(pos); pos += part.length; }

  const tree = Buffer.alloc(nodeCount * 6);
  const recordValue = (c) => (c === null ? nodeCount : c.children ? c.id : nodeCount + 16 + offsets[c.data]);
  nodes.forEach((node, i) => {
    tree.writeUIntBE(recordValue(node.children[0]), i * 6, 3);
    tree.writeUIntBE(recordValue(node.children[1]), i * 6 + 3, 3);
  });

  const metadata = encode({
    node_count: nodeCount,
    record_size: 24,
    ip_version: 6,
    database_type: databaseType,
    languages: ['en'],
    binary_format_major_version: 2,
    binary_format_minor_version: 0,
    build_epoch: buildEpoch,
    description: { en: 'synthetic test data' },
  });
  return Buffer.concat([
    tree,
    Buffer.alloc(16),
    ...dataParts,
    Buffer.from('ABCDEF4D61784D696E642E636F6D', 'hex'),
    metadata,
  ]);
}
