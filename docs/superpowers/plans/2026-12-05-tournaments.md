# Tournaments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Leaderboard tournaments for casino and sportsbook whose prize pool grows with each entry, with a demo mode that runs them with seed players.

**Architecture:** Pure engine (pool, ranking, prize split) + two tenant models + a service for join/settle/cancel (ledger, Mongo transactions) + a per-minute job (scores, finishing, demo simulation) + player and admin REST routes + React pages.

**Tech Stack:** Node 24, Express, Mongoose, node:test; React + Vite client, i18n dictionaries (8 locales).

**Spec:** `docs/superpowers/specs/2026-12-05-tournaments-design.md`

## Global Constraints

- Tenant models via `defineTenantModel`; id lookups via `tenantFilter`/`scopeTenantId`; jobs via `forEachTenant`.
- Money: `adjustBalance` + `createTransaction` with idempotency keys inside `withTransactionRetry`; types `tournament_entry`, `tournament_prize`, `tournament_refund`.
- Demo features only when `getDemoFlags().data` is true (single mode).
- Admin routes: `admin:settings:read` / `admin:settings:write` + `blockDemoAdmin` on writes, audited with `AdminAction`.
- Default prize table: `[30, 20, 12, 8, 6, 4.8, 4.8, 4.8, 4.8, 4.8]`.
- New client strings in all 8 dictionaries.

## Review Focus

1. Two concurrent joins by the same player: one entry, one debit (unique index + idempotency key).
2. Pay prizes clicked twice: second call pays nothing.
3. Ties across the last paid rank: tied players split the covered prizes, totals equal the pool.
4. Fewer scoring players than prize ranks: whole pool paid.
5. Demo players never in a real tournament; demo tournaments never touch the ledger.

---

### Task 1: Engine (`server/src/services/tournaments/engine.js`)

Exports `computePool(t, entryCount)`, `rankEntries(entries)` (score desc, ties share rank, score ≤ 0 unranked),
`distributePrizes(pool, percents, ranked)`, `maskName(name)`, `phaseOf(t, now)`, `validatePercents(p)`.
Test: `server/test/tournamentEngine.test.js` (pool with/without cap and boost; ties split; redistribution; rounding remainder to rank 1; phase boundaries).

### Task 2: Models

`server/src/models/Tournament.js`, `server/src/models/TournamentEntry.js` (unique `{tournamentId, userId}`), Transaction enum additions.

### Task 3: Scoring (`server/src/services/tournaments/scoring.js`)

`computeScores(tournament, entries)` aggregating `CasinoRound` and `Bet` per scoring rule and window.
Test: `server/test/tournamentScoring.test.js` (DB): window, joinedAt, min stake/odds, currency, seed rows, cancelled bets.

### Task 4: Service (`server/src/services/tournaments/service.js`)

`joinTournament`, `refreshTournament` (scores + pool + finish at endsAt), `settleTournament` (pay or demo-settle),
`cancelTournament` (refund), `addDemoPlayers`, `simulateDemoTick`, `ensureDemoAutopilot`.
Test: `server/test/tournamentService.test.js` (DB, replica set): join debit + idempotent; insufficient funds; RG block;
pay once; cancel refunds; demo isolation.

### Task 5: Job + routes

`server/src/jobs/tournaments.js` (every 60 s, `forEachTenant`), started in `server.js`.
Player routes `server/src/routes/tournaments.js` (`GET /`, `GET /:id`, `POST /:id/join`), admin routes in `routes/admin.js`
(`/admin/tournaments...`), validators, controller `server/src/controllers/tournaments.js`.
Test: `server/test/tournamentRoutes.test.js` for validation and masking.

### Task 6: Client

`client/src/pages/Tournaments.jsx`, `client/src/pages/TournamentDetail.jsx`, `client/src/pages/admin/Tournaments.jsx`,
shared `client/src/components/tournaments/*`, routes in `App.jsx`, nav links, i18n keys (8 locales).

### Task 7: Docs, changelog, verification

`CHANGELOG.md` `[Yayınlanmadı]`, product doc, full server suite once, client build and tests, leak scan.
