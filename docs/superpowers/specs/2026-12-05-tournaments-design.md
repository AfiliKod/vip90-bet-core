# Tournaments with a growing prize pool — design

Date: 2026-12-05. Owner request: add a tournament feature to the casino and sportsbook whose prize pool grows with
participation; research what other platforms offer, decide design, format and presentation, plan and implement it.
In demo mode, demo players are assigned to tournaments and winners and losers are assigned when a tournament ends.

## Research summary

- **Leaderboard races (crypto casinos, e.g. daily/weekly races):** every qualifying wager earns points over a fixed
  window; the top N share a pool; results reset per period. Some weight points by game house edge.
- **Slot tournaments (provider networks such as Drops & Wins):** rank by the sum of win multipliers (win / bet), so
  a small stake can beat a large one. This needs bet and win in one record; our casino provider writes them as
  separate rounds, so a multiplier score cannot be computed for every provider.
- **Sportsbook tournaments:** points from the odds of winning bets (not stake), with a minimum stake and minimum odds;
  wagered amount as a tiebreak or a separate board. Ties in a prize position split the prize.
- **Buy-in tournaments (poker-style):** the pool is a guaranteed amount plus a share of each buy-in; the more
  entries, the larger the pool. Payouts are top-heavy (1st place 20-30 %) over roughly the top 10-20 %.

## Decisions

1. **Format: leaderboard tournament with a growing pool.** A tournament has a time window, a scope (casino,
   sports or both) and a scoring rule. Players join explicitly (free or with an entry fee). Only activity after
   joining and inside the window counts.
2. **Pool = guaranteed + Σ per entry (entry fee × contribution % + operator boost per entry)**, optionally capped.
   The pool therefore grows with every participant even in free tournaments (boost per entry). The pool shown to
   players is always the current value; the UI shows how much each new entry adds.
3. **Scoring rules** (one per tournament):
   - `wager`: 1 point per unit staked (casino round stakes, sports bet stakes). Works for every provider.
   - `wins`: 1 point per unit won (casino payouts, sports winning returns).
   - `odds` (sports only): 100 × total odds of each winning bet.
   Filters: minimum stake per round/bet, minimum total odds (sports), tournament currency, seed rows excluded.
   Cancelled sports bets never count; pending bets count only once settled (for `wins`/`odds`).
4. **Prizes:** a percent table per rank (default 30/20/12/8/6 and 4.8 × 5 for ranks 6-10, total 100). Only
   participants with a score above zero place. Equal scores share the same rank and split the prizes of the ranks
   they cover. If fewer players place than the table has ranks, the unused percentages are redistributed in
   proportion to the used ones, so the whole pool is paid. Amounts are floored to 2 decimals; the remainder goes to
   the first rank.
5. **Lifecycle:** `draft` → `published` (upcoming until `startsAt`, running until `endsAt`) → `finished` (ranks and
   prizes computed by the job) → `settled` (prizes paid) or `cancelled` (entry fees refunded).
   Joining is allowed while published and before `endsAt`. Scores refresh every minute.
6. **Money moves only on explicit actions:** a player's own join (entry fee debit) and the admin's "pay prizes" and
   "cancel and refund" actions in the panel. Every movement is a ledger transaction with an idempotency key
   (`tournament_entry_<t>_<u>`, `tournament_prize_<t>_<u>`, `tournament_refund_<t>_<u>`) inside a Mongo
   transaction, and admin actions are audited. New transaction types: `tournament_entry`, `tournament_prize`,
   `tournament_refund`. Joining runs the responsible-gaming eligibility check for a bet of the entry fee.
7. **Demo mode (single mode, `DEMO_DATA=true`):** tournaments can be marked demo. In a demo tournament:
   - demo (seed) players can be assigned by the admin; real players join for free (no ledger) and the UI says so;
   - every entry, demo or real, grows the pool by the nominal entry value;
   - a demo job moves demo players' scores every minute and adds a few new demo entrants while it runs;
   - at `endsAt` the tournament is ranked and settled automatically: winners and losers are assigned, prizes are
     marked as demo payouts (no ledger, no real money);
   - an optional autopilot (admin toggle) keeps one running and two upcoming demo tournaments from templates.
   Demo players can never be added to a real tournament, and a real tournament cannot be switched to demo.
8. **Presentation:**
   - Player: `/tournaments` with Running / Upcoming / Finished tabs; cards show scope badge, demo badge, the pool
     (large, counting up as it grows), "+X per entry", participants, entry fee or "Free", countdown and top 3.
     `/tournaments/:id`: hero with pool and countdown, join button with fee confirmation, own rank, leaderboard
     (masked player names), prize table, rules and how the pool grows. Navbar and footer link.
   - Admin: Engagement → Tournaments. List with phase, pool, entries; create/edit form (scope, scoring, window,
     fees, pool parameters, prize table, demo flag); detail with leaderboard and actions: publish, end now (demo),
     pay prizes, cancel and refund, assign N demo players; autopilot toggle (demo only).
9. **Multi-tenant:** `Tournament` and `TournamentEntry` are tenant models; controllers scope id lookups; jobs run per
   tenant with `forEachTenant`. Demo jobs never run in multi mode (existing demo flag rule).
10. **Player privacy:** leaderboards show masked usernames (first 2 characters + `***` + last 2); the player sees
    their own row unmasked.

## Non-goals (v1)

Rebuys and re-entries, multiplier scoring, per-game selection, prize types other than cash, real-time sockets
(clients poll every 15 s), tournament chat.

## Anti-goals

- Fake players competing against real money in a real tournament.
- Any balance change without a ledger row, or a prize paid twice.
