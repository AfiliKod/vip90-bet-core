import CasinoRound from '../../models/CasinoRound.js';
import Bet from '../../models/Bet.js';
import { addModuleRoundScores } from './moduleRounds.js';

/**
 * Tournament scores from recorded play (spec §3). Nothing is written here.
 *
 * Only activity of the entry's player, in the tournament currency, after the
 * player joined and inside [startsAt, min(endsAt, now)) counts. Seed rows never
 * count. Casino providers write the stake and the win as separate rounds, so
 * `wager` sums stakes and `wins` sums payouts; a cancelled casino stake (a round
 * noted `bet_cancel`, refund in `net`) is taken back off `wager`.
 *
 * Settled rounds of product modules (`ModuleCasinoRound`, reported through
 * `recordModuleCasinoRound`) count as casino play of the same player under the
 * same rules, by their settle time (`moduleRounds.js`).
 *
 * @param {object} t tournament
 * @param {Array<{userId:any, joinedAt:Date}>} entries
 * @param {{ now?: Date }} [options]
 * @returns {Promise<Map<string, number>>} userId -> score (2 decimals)
 */
export async function computeScores(t, entries, { now = new Date() } = {}) {
  const scores = new Map(entries.map((e) => [String(e.userId), 0]));
  if (!entries.length) return scores;
  const end = new Date(Math.min(new Date(t.endsAt).getTime(), now.getTime()));
  const start = new Date(t.startsAt);
  const windows = entries
    .map((e) => ({ userId: e.userId, from: new Date(Math.max(start.getTime(), new Date(e.joinedAt || start).getTime())) }))
    .filter((w) => w.from < end);
  if (!windows.length) return scores;

  const add = (userId, v) => {
    const k = String(userId);
    scores.set(k, (scores.get(k) || 0) + (Number(v) || 0));
  };

  for (let i = 0; i < windows.length; i += 300) {
    const chunk = windows.slice(i, i + 300);
    const or = chunk.map((w) => ({ userId: w.userId, createdAt: { $gte: w.from, $lt: end } }));

    if (t.scope === 'casino' || t.scope === 'all') {
      if (t.scoring === 'wager' || t.scoring === 'wins') {
        const minBet = Number(t.minBet) || 0;
        const rows = await CasinoRound.aggregate([
          { $match: { $or: or, currency: t.currency, isSeed: { $ne: true } } },
          { $group: {
            _id: '$userId',
            staked: { $sum: { $cond: [{ $and: [{ $gt: ['$bet', 0] }, { $gte: ['$bet', minBet] }] }, '$bet', 0] } },
            cancelled: { $sum: { $cond: [{ $and: [{ $eq: ['$note', 'bet_cancel'] }, { $gt: ['$net', 0] }] }, '$net', 0] } },
            won: { $sum: { $cond: [{ $and: [{ $gt: ['$payout', 0] }, { $ne: ['$note', 'bet_cancel'] }] }, '$payout', 0] } },
          } },
        ]);
        for (const r of rows) add(r._id, t.scoring === 'wager' ? Math.max(0, r.staked - r.cancelled) : r.won);
        await addModuleRoundScores(t, chunk.map((w) => ({ userId: w.userId, settledAt: { $gte: w.from, $lt: end } })), add);
      }
    }

    if (t.scope === 'sports' || t.scope === 'all') {
      const match = {
        $or: or,
        currency: t.currency,
        isSeed: { $ne: true },
        stake: { $gte: Number(t.minBet) || 0 },
        totalOdds: { $gte: Number(t.minOdds) || 1 },
      };
      if (t.scoring === 'wager') match.status = { $in: ['pending', 'won', 'lost'] };
      else match.status = 'won';
      const value = t.scoring === 'wager' ? '$stake'
        : t.scoring === 'wins' ? '$potentialWin'
          : { $round: [{ $multiply: ['$totalOdds', 100] }, 0] };
      const rows = await Bet.aggregate([
        { $match: match },
        { $group: { _id: '$userId', v: { $sum: value } } },
      ]);
      for (const r of rows) add(r._id, r.v);
    }
  }

  for (const [k, v] of scores) scores.set(k, Math.round(v * 100) / 100);
  return scores;
}
