/**
 * Small zero-dependency lcov helpers for CI: parse, merge, total and format coverage reports.
 */

/** Parses lcov text into Map<sourceFile, { lines: Map<line, hits>, branches: Map<key, hits>, functions: Map<key, hits> }>. */
export function parseLcov(text, normalize = (p) => p) {
  const files = new Map();
  let cur = null;
  const fnLine = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const sf = normalize(line.slice(3));
      cur = files.get(sf) || { lines: new Map(), branches: new Map(), functions: new Map() };
      files.set(sf, cur);
      fnLine.clear();
    } else if (!cur) {
      continue;
    } else if (line.startsWith('DA:')) {
      const [ln, hits] = line.slice(3).split(',');
      cur.lines.set(ln, (cur.lines.get(ln) || 0) + (Number(hits) || 0));
    } else if (line.startsWith('BRDA:')) {
      const [ln, block, branch, taken] = line.slice(5).split(',');
      const key = `${ln},${block},${branch}`;
      cur.branches.set(key, (cur.branches.get(key) || 0) + (taken === '-' ? 0 : Number(taken) || 0));
    } else if (line.startsWith('FN:')) {
      const [ln, ...name] = line.slice(3).split(',');
      fnLine.set(name.join(','), ln);
    } else if (line.startsWith('FNDA:')) {
      const [hits, ...name] = line.slice(5).split(',');
      const n = name.join(',');
      const key = `${fnLine.get(n) ?? '?'},${n}`;
      cur.functions.set(key, (cur.functions.get(key) || 0) + (Number(hits) || 0));
    } else if (line === 'end_of_record') {
      cur = null;
    }
  }
  return files;
}

/** Merges parsed reports (from parseLcov) into one by summing hit counts. */
export function mergeParsed(reports) {
  const out = new Map();
  for (const rep of reports) {
    for (const [sf, data] of rep) {
      const into = out.get(sf) || { lines: new Map(), branches: new Map(), functions: new Map() };
      for (const kind of ['lines', 'branches', 'functions']) {
        for (const [k, v] of data[kind]) into[kind].set(k, (into[kind].get(k) || 0) + v);
      }
      out.set(sf, into);
    }
  }
  return out;
}

const count = (m) => ({ found: m.size, hit: [...m.values()].filter((v) => v > 0).length });

/** Totals of a parsed report: { total: {lines, branches, functions}, files: Map<sf, {lines, branches, functions}> }. */
export function totals(parsed) {
  const total = { lines: { found: 0, hit: 0 }, branches: { found: 0, hit: 0 }, functions: { found: 0, hit: 0 } };
  const files = new Map();
  for (const [sf, data] of parsed) {
    const f = { lines: count(data.lines), branches: count(data.branches), functions: count(data.functions) };
    files.set(sf, f);
    for (const k of Object.keys(total)) {
      total[k].found += f[k].found;
      total[k].hit += f[k].hit;
    }
  }
  return { total, files };
}

export const summarizeLcov = (text) => totals(parseLcov(text));

/** Writes a parsed report back as lcov text. */
export function toLcov(parsed) {
  const out = [];
  for (const [sf, data] of [...parsed].sort(([a], [b]) => a.localeCompare(b))) {
    out.push('TN:', `SF:${sf}`);
    for (const [key, hits] of data.functions) {
      const [ln, ...name] = key.split(',');
      out.push(`FN:${ln},${name.join(',')}`, `FNDA:${hits},${name.join(',')}`);
    }
    const fn = count(data.functions);
    out.push(`FNF:${fn.found}`, `FNH:${fn.hit}`);
    for (const [key, hits] of data.branches) out.push(`BRDA:${key},${hits}`);
    const br = count(data.branches);
    out.push(`BRF:${br.found}`, `BRH:${br.hit}`);
    for (const [ln, hits] of [...data.lines].sort((a, b) => Number(a[0]) - Number(b[0]))) out.push(`DA:${ln},${hits}`);
    const ln = count(data.lines);
    out.push(`LF:${ln.found}`, `LH:${ln.hit}`, 'end_of_record');
  }
  return `${out.join('\n')}\n`;
}

/** Formats "{ hit, found }" as "84.1% (1234/1467)", or "n/a" when found === 0. */
export function pct(c) {
  if (!c || !c.found) return 'n/a';
  return `${((100 * c.hit) / c.found).toFixed(1)}% (${c.hit}/${c.found})`;
}
