/**
 * Tournament engine: pure functions for the prize pool, ranking and prize split.
 * No database access, so every rule here is unit-tested in isolation
 * (test/tournamentEngine.test.js). Design: docs/superpowers/specs/2026-12-05-tournaments-design.md.
 */

export const DEFAULT_PRIZE_PERCENTS = Object.freeze([30, 20, 12, 8, 6, 4.8, 4.8, 4.8, 4.8, 4.8]);

const round2 = (n) => Math.round(n * 100) / 100;
const floor2 = (n) => Math.floor(n * 100 + 1e-7) / 100;

/** What one entry adds to the pool: its share of the entry fee plus the operator boost. */
export function perEntryContribution(t) {
  const fee = Math.max(0, Number(t.entryFee) || 0);
  const pct = Math.min(100, Math.max(0, Number(t.poolContributionPct) || 0));
  const boost = Math.max(0, Number(t.poolPerEntry) || 0);
  return round2(fee * pct / 100 + boost);
}

/** Current prize pool for `entryCount` entries: guaranteed + Σ per entry, capped at `maxPool` when set. */
export function computePool(t, entryCount) {
  const guaranteed = Math.max(0, Number(t.guaranteedPool) || 0);
  const pool = guaranteed + perEntryContribution(t) * Math.max(0, entryCount || 0);
  const cap = Number(t.maxPool) || 0;
  return round2(cap > 0 ? Math.min(pool, Math.max(cap, guaranteed)) : pool);
}

/** The prize table must be 1-100 positive percentages adding up to 100. */
export function validatePercents(percents) {
  if (!Array.isArray(percents) || percents.length === 0 || percents.length > 100) return false;
  if (!percents.every((p) => typeof p === 'number' && Number.isFinite(p) && p > 0)) return false;
  const sum = percents.reduce((a, b) => a + b, 0);
  return Math.abs(sum - 100) < 0.01;
}

/**
 * Orders entries by score (desc), then earlier joinedAt. Entries with a score
 * of zero or less are not ranked (rank null). Equal scores share a rank
 * ("1, 2, 2, 4").
 * @param {Array<{score:number, joinedAt?:Date|string}>} entries
 * @returns {Array<object & {rank:number|null}>} new objects, ranked first
 */
export function rankEntries(entries) {
  const sorted = [...entries].sort((a, b) => {
    const d = (Number(b.score) || 0) - (Number(a.score) || 0);
    if (d !== 0) return d;
    return new Date(a.joinedAt || 0) - new Date(b.joinedAt || 0);
  });
  let lastScore = null;
  let lastRank = 0;
  return sorted.map((e, i) => {
    const score = Number(e.score) || 0;
    if (score <= 0) return { ...e, rank: null };
    const rank = score === lastScore ? lastRank : i + 1;
    lastScore = score;
    lastRank = rank;
    return { ...e, rank };
  });
}

/**
 * Splits `pool` over ranked entries using the percent table.
 * - Tied entries split the percentages of all ranks they cover.
 * - When fewer entries place than the table has ranks, the unused percentages
 *   are redistributed in proportion to the used ones (the whole pool is paid).
 * - Amounts are floored to 2 decimals; the rounding remainder goes to the
 *   best-ranked entry.
 * @returns {Array<object & {prize:number}>} same order as `ranked`
 */
export function distributePrizes(pool, percents, ranked) {
  const out = ranked.map((e) => ({ ...e, prize: 0 }));
  const placed = out.filter((e) => e.rank != null).sort((a, b) => a.rank - b.rank);
  if (!placed.length || !(pool > 0)) return out;

  // Positions 1..N in rank order; group ties and give each group the sum of the
  // percentages of the positions it occupies.
  const shares = new Map(); // entry -> percent
  let pos = 0;
  let usedTotal = 0;
  for (let i = 0; i < placed.length;) {
    let j = i;
    while (j < placed.length && placed[j].rank === placed[i].rank) j++;
    const group = placed.slice(i, j);
    let groupPct = 0;
    for (let k = pos; k < pos + group.length && k < percents.length; k++) groupPct += percents[k];
    pos += group.length;
    for (const e of group) shares.set(e, groupPct / group.length);
    usedTotal += groupPct;
    i = j;
    if (pos >= percents.length) break;
  }
  if (usedTotal <= 0) return out;

  let paid = 0;
  let first = null;
  for (const e of placed) {
    const pct = shares.get(e) || 0;
    if (pct <= 0) continue;
    e.prize = floor2(pool * pct / usedTotal);
    paid += e.prize;
    if (!first) first = e;
  }
  if (first) first.prize = round2(first.prize + round2(pool - paid));
  return out;
}

/** "shadow_wolf1234" -> "sh***34". Short names keep only the first character. */
export function maskName(name) {
  const s = String(name || '');
  if (s.length <= 4) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

/** Player-facing phase: draft | upcoming | running | finished | settled | cancelled. */
export function phaseOf(t, now = new Date()) {
  if (t.status === 'draft' || t.status === 'cancelled' || t.status === 'settled' || t.status === 'finished') return t.status;
  if (now < new Date(t.startsAt)) return 'upcoming';
  if (now < new Date(t.endsAt)) return 'running';
  return 'finished';
}
