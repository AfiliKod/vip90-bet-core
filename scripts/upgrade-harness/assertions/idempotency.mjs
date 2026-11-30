/**
 * End-state comparison for rows U6 (interrupted and rerun) and U6b (run twice).
 *
 * Compares two `collectDbState(db, { hashes })` snapshots: the collection list, the document
 * count of every collection, its index definitions and its document hash (`canonicalValue` in
 * run.mjs replaces values a migration takes from the clock or a random source, so two runs of
 * the same snapshot hash alike exactly when they wrote the same data).
 */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * @param {{ counts: object, indexes: object, documentHashes?: object }} expected the uninterrupted run
 * @param {{ counts: object, indexes: object, documentHashes?: object }} actual the run being checked
 * @returns {{ equal: boolean, differences: string[] }}
 */
export function diffStates(expected, actual) {
  const differences = [];
  const collections = [...new Set([...Object.keys(expected.counts), ...Object.keys(actual.counts)])].sort();
  for (const name of collections) {
    if (!(name in expected.counts)) { differences.push(`${name}: extra collection`); continue; }
    if (!(name in actual.counts)) { differences.push(`${name}: missing collection`); continue; }
    if (expected.counts[name] !== actual.counts[name]) {
      differences.push(`${name}: ${actual.counts[name]} documents, expected ${expected.counts[name]}`);
    }
    if (!same(expected.indexes[name], actual.indexes[name])) {
      const a = (actual.indexes[name] ?? []).map((i) => i.name);
      const e = (expected.indexes[name] ?? []).map((i) => i.name);
      differences.push(`${name}: index definitions differ (extra [${a.filter((n) => !e.includes(n)).join(', ')}], missing [${e.filter((n) => !a.includes(n)).join(', ')}])`);
    }
    if (expected.documentHashes && actual.documentHashes
      && expected.documentHashes[name] !== actual.documentHashes[name]) {
      differences.push(`${name}: document contents differ`);
    }
  }
  return { equal: differences.length === 0, differences };
}

/** A harness check (`{ name, ok, detail }`) from `diffStates`. */
export function checkSameState(name, expected, actual) {
  const { equal, differences } = diffStates(expected, actual);
  const collections = Object.keys(actual.counts).length;
  return {
    name,
    ok: equal,
    detail: equal
      ? `${collections} collections: counts, index definitions${actual.documentHashes ? ' and document hashes' : ''} identical`
      : differences.slice(0, 12).join('; ') + (differences.length > 12 ? ` (+${differences.length - 12} more)` : ''),
  };
}

/** Interruption points for a pass of `total` applied migrations: 1, the middle, the last but one. */
export function interruptionPoints(total) {
  return [...new Set([1, Math.ceil(total / 2), total - 1])].filter((n) => n >= 1 && n < total).sort((a, b) => a - b);
}

export default { diffStates, checkSameState, interruptionPoints };
