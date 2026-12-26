# Known Limitations

**Last verified:** 2026-10-08 against commit `n/a` (verification predates this repository's public history)
**Next verification:** 2027-04-08
**Owner:** repository maintainers (`@AfiliKod`)

## Freshness and maintenance convention

- **Header:** every verification pass updates **Last verified** using the fixed format `Last verified: <date> against <commit>` (the commit whose tree was read), advances **Next verification** by 6 months, and adds a line to the verification log below.
- **Freshness rule:** this document is trusted until **Next verification**. Past that date it is stale: treat every open item below as unverified until a pass updates the header, even though the prose stays in place.
- **Owner:** the repository maintainers own the schedule; any contributor may re-verify in a PR that updates the header and the log.
- **Resolved items:** when an item is fixed, retitle its heading to `<item> — RESOLVED <date>` and keep a one-line outcome (what changed and where it is tested). Do not delete the section while another document links its anchor; delete only items that were never limitations or have no inbound anchor and no historical value.
- **Splitting:** keep one file. Commercial scope, ledger, i18n and deploy notes are short enough to share a path, and other documents link headings in this file; split only when one topic starts changing independently often enough to cause unrelated diff churn.

### Verification log

- 2026-10-08 — i18n coverage and deploy notes re-measured; SMS sender screen, referral settings and add-on `sourceId` resolved.
- 2026-10-03 — documentation audit, then updated after the code fixes of internal PR #132; items marked RESOLVED 2026-10-03 were checked in the core code; where a fix lives in an add-on submodule (`server/src/premium/*`, not checked out in the documentation worktree) it is stated from the fix reports and was not re-read here.
- 2026-09-17 — verification after the PAM/Risk-Fraud Completion plan.

## 1.2.0 Current Limitations

- Capacity measurement exists; there is no horizontal scaling, traffic distribution, or automatic intervention when a threshold is exceeded.
- `ProviderFeeSchedule` calculates daily fees only from positive GGR of casino-round providers. There is no `providerFees` source for sports or other provider types.
- Verified chargeback intake comes from Slikair notifications; no equivalent source exists for another payment provider.
- A provider schedule's monthly minimum fee is not applied to the daily NGR total; it is contract information.

This document lists features that are **defined but not end-to-end connected** or **partially functional** in the codebase. The goal is for the operator to be aware of this before encountering a situation where "I see a field/service in the panel but the behavior isn't what I expected." Each item has been verified by reading the relevant code.

**Resolved since the last pass, no longer limitations:** the Agent/reseller admin UI (previously only an HTTP API existed with no way to use it — `client/src/pages/admin/Agents.jsx` now provides agent creation, player assignment, commission transfer, internal PR #76), Agent-to-player fund transfer is now fully atomic on BOTH sides (the player-side credit was still read-modify-write outside any DB transaction until the 2026-09-17 final review caught it — both legs now run inside a `mongoose` session via `withTransactionRetry`, mirroring `bank.js approve`), Responsible Gaming daily/weekly/monthly limit tracking (previously dead code — `updateDailyStats` is now wired into the deposit and bet-placement flows, rewritten with an atomic reset+`$inc` pattern that is safe under concurrent requests, and extended to weekly/monthly buckets), the RG player-facing UI (previously nonexistent — `client/src/pages/ResponsibleGaming.jsx` now lets players set deposit/loss/wager limits and activate cool-off/self-exclusion), the Reconciliation admin UI (previously nonexistent despite a complete backend — `client/src/pages/admin/Reconciliation.jsx` now provides job creation, start, item review and resolution), and the Sumsub webhook timestamp header (previously optional — now mandatory, closing a replay-protection gap). Full detail is in the internal plan document `docs/superpowers/plans/2026-09-16-pam-risk-completion.md` (internal planning files are not published to this repository).

## Rewards on noncustodial operators

Tournament prizes and refunds and fixed-amount promotion bonuses reach a noncustodial operator's players through the product module's `rewardPayout` hook ([Reward payouts](13-product-module-api.md#reward-payouts)), and a module player's settled rounds score in tournaments through `recordModuleCasinoRound` ([Module casino rounds](13-product-module-api.md#module-casino-rounds)). By design (owner decision 2026-12-22), not a gap:

- **Tournaments are free-roll** on a noncustodial operator: a paid join is refused (`PAID_ENTRY_UNAVAILABLE`). **Deposit bonuses come from the product module's own programme** (for NC: the first five wallet deposits), so a CORE deposit-match promotion (`welcome`) is refused (`DEPOSIT_MATCH_UNAVAILABLE`). The admin tournament and promotion editors hide both options there and list existing records that still carry one with a warning ([Admin tools](11-admin-araclari.md)); those records are not changed.

Remaining limits:

- **Cost timing:** a payout counts as a reward cost on the day it was handed to the module; a promotion bonus the module later reports as forfeited (wagering not met before its deadline) is subtracted on the day CORE records the report, not on the day it was granted.
- **Game weights on module play:** a module applies a promotion's `gameWeights` to its own play by game type (NC: all chain rounds are `inhouse`); per-game weights finer than CORE's game types are not available.

## Commercial scope: what is core and what is a paid add-on

The core platform (accounts, wallet, bonus/wagering, KYC, risk, admin) is the base product. **In-house Games (15 games), Sports Betting and Casino Content are separate paid add-ons** (private submodules under `server/src/premium/`); the core starts without them (`503 MODULE_NOT_INSTALLED` on their routes). Installation steps: [01 — Installation § Add-on modules](01-kurulum.md#add-on-modules-in-house-games-sports-betting-casino-content). The game front end (`game-host`) is a separate app, not in Docker Compose; it is built, deployed and restarted on its own, independently of the main application.

## SMS sender screen — RESOLVED 2026-10-08

The SMS sender registry (`client/src/pages/admin/SmsSenders.jsx`: account type, verified trial numbers, approved countries) had no route between 2026-10-06 and 2026-10-08, so SMS could not be set up from the panel. It now opens inside **Settings → Modules → SMS Gateway** ("Manage senders" expands it in the card); closing it refreshes the card's send-gate status.

## Live Casino — planned, not in this release

Live dealer tables/video games are a planned future update. There is no `live-casino` entry in `server/src/modules/registry.js`, no connector and no gate; nothing about it appears in the admin Modules screen.

## Casino content provider — bonus call needs a provider-side permission

`POST /api/admin/igames/bonus/start` calls the provider's `call_start`. If the feature is not enabled for your agent account at the provider, the provider answers `PERMISSION_ERROR` (code 1010); the platform maps it to `403 PROMO_PERMISSION_DISABLED` and the admin UI shows "This feature is disabled for your account at the provider" (`server/src/services/casinoPromo/providerErrors.js`). Ask your aggregator to enable bonus calls for the agent before relying on **Casino Provider → Bonus & Freeround**.

## Casino content provider — freeround API is not documented by the provider

The provider's freeround endpoints (`freeround/create`, `freeround/cancel`) are not documented, so two details are assumptions that still await live verification (`server/src/services/casinoPromo/grants.js`, `limits.js`):

- **`expirationDate` format** — sent as Unix **seconds** (`FREEROUND_EXPIRATION_UNIT = 'seconds'`); if the provider expects milliseconds, change that one constant.
- **`fr_id` return** — the provider may not return a freeround id in the create response. When it does (`fr_id`/`frId`/`id`) it is stored; without it the grant cannot be cancelled from the panel (`409 PROMO_NOT_CANCELLABLE`).

Until verified against the live provider, treat freeround grants as experimental.

## Cloudflare Turnstile and admin IP allowlist — RESOLVED 2026-10-03

Both are implemented and **off by default**. Turnstile turns on when `TURNSTILE_SECRET_KEY` and `TURNSTILE_SITE_KEY` are both set (register, login, forgot-password; the client renders the widget); `ADMIN_ALLOWED_IPS` turns on the IP/CIDR restriction (`403 ADMIN_IP_NOT_ALLOWED`) for every staff endpoint and the live admin socket room (since PR-3; before it covered only `/api/admin/*`). Still open for the operator: behind Cloudflare and another proxy the real client IP may not reach `req.ip` (use proxy real-IP handling or `ADMIN_IP_TRUST_CF_HEADER=true` only if the origin accepts Cloudflare traffic only), and the login endpoints (`/api/auth/login`, `/api/auth/2fa/login`) are outside the allowlist. See [02 — Configuration](02-yapilandirma.md).

## KYC — withdrawal gate RESOLVED 2026-10-03

With the `kyc-verification` module enabled, every player withdrawal (bank, transactions, crypto) requires an approved KYC (`403 KYC_REQUIRED`, `server/src/middleware/kycGate.js`), and `expireOldKyc()` now runs daily. Which actions need KYC is now set by the compliance policy (`kycRequiredFor`, [14 — Compliance Policy](14-compliance-policy.md)); the platform default lists only withdrawal, and a jurisdiction or operator policy can add deposits (bank and transactions deposit routes). What remains: with the module disabled (a new install starts with it enabled, but the operator can switch it off in the wizard or under Settings → Modules) nothing is required; bets and game launches are not gated by KYC yet; the older `checkKycRequired`/`requireKyc` helpers (amount-based `KYC_REQUIREMENTS`) are still unused.

## Casino provider routes and setup wizard keys — RESOLVED 2026-10-03

`/api/igames/*` now also accepts a token saved from **Settings → Modules → Casino Content** (and the health check sees panel-saved SMTP/Igames credentials). The setup wizard writes the real keys the site reads (`branding.siteName`, `currency.code`, selected modules); the currency is limited to the registered TRY/USD/EUR. (The Igames fix is add-on code, taken from the fix report.)

## i18n — admin panel partly English in 6 languages

`client/src/i18n/dictionaries/` has 8 languages with the same ~2,790 keys each; `tr` and `en` are complete.

- **Player screens — RESOLVED 2026-10-08:** the Responsible Gaming page and the KYC flow (77 strings) and the remaining general interface strings (pagination, ordering buttons, legal page dates, payment states) are translated in `ko`, `th`, `es`, `ja`, `pt` and `de`. What still equals the English text there is the same in that language too: game and brand names, payment method names, "Casino", "Bonus", "Live" and similar.
- **Admin panel:** about 470–560 strings per language are still English in those six languages, largest groups Reconciliation, Demo Data, KYC review, Agents and the navigation (measured 2026-10-08).

## Deployment gaps — RESOLVED 2026-10-03

- `npm run install:all` / `dev` / `dev:games` / `build:game-host` skip missing add-on directories with a warning (`scripts/optional-run.mjs`).
- The Docker image now copies `docs/product/` and `CHANGELOG.md` (the chatbot's knowledge base); `.env.docker.example` lists the core and add-on variable groups.
- Odds: there is no third-party odds API in the code any more (the legacy The Odds API client and `dataSync` job were deleted); odds come only from the hosted odds feed (`https://feed.vip90.bet`). `ODDS_API_KEY`/`ODDS_API_SPORT` are gone from the code; `ODDS_PROVIDER` is not wired to anything.
- Still open: `game-host` is not built or updated by the deploy.

## Agent (reseller) system — IMPLEMENTED (API + admin UI)

The agent/reseller system is now fully implemented, API through UI:

- **Model**: `server/src/models/Agent.js` — Agent model with balance, commission rates, player ownership
- **Service**: `server/src/services/agent.js` — Create/update agents, assign players, transfer funds, pay commissions
- **Routes**: `server/src/routes/agent.js` — Admin API for agent management
- **Controller**: `server/src/controllers/agent.js` — Full CRUD operations, fund transfer wrapped in a DB transaction
- **Admin UI**: `client/src/pages/admin/Agents.jsx` — list/paginate agents, create agent, assign player, transfer commission
- **Commission**: Automatic commission on player losses, configurable rates per agent

The system supports:
- Creating agents from existing users
- Assigning players to agents
- Agent-to-player fund transfers with dual transaction records, both sides atomic (`$gte + $inc` on the agent side since 2026-09-16, `$inc` on the player side since 2026-09-17) and the whole transfer wrapped in one DB transaction (2026-09-17)
- Commission calculation and payment
- Agent statistics and player management
- Service-layer errors now mapped to proper HTTP status codes (404/400/409) — 2026-09-17

## Affiliate/referral system is single-tier

`server/src/services/referralCommission.js` contains `payReferralCommission(userId, houseProfit)`. When a user plays bets/games and generates house profit, a percentage of the house profit — the stored commission rate, **default 10%** (`server/src/config/referral.js`), adjustable from the admin panel via `GET/PUT /admin/referral/settings` (permission `admin:referral:rates`), with an `enabled` switch — is paid **only to the person who directly invited that user**:

```js
const commission = parseFloat((houseProfit * settings.commissionRate / 100).toFixed(2));
...
const referrer = await User.findByIdAndUpdate(
  bettor.referredBy,
  { $inc: { balance: commission, totalReferralEarnings: commission } },
  ...
);
```

**Rate/enable switch persisted — RESOLVED 2026-10-08.** `PUT /api/admin/referral/settings` used to change only an in-memory object (reset on every restart/deploy, different per process). The values are now stored in the `Setting` collection (`referral.enabled`, `referral.commissionRate`; `server/src/services/referralSettings.js`) and read with a 30-second cache; `config/referral.js` holds only the defaults used when nothing is stored. Tests: `server/test/referralSettings.test.js`.

There's no mechanism to walk up the `bettor.referredBy` chain and also pay 2nd or 3rd tier referrers — the system is a flat single-tier "you brought them, you earn" model (`GET /admin/users/:id/referral-tree` returns a read-only 3-level tree for viewing; it pays nothing). If you're looking for a multi-tier affiliate/MLM structure, this requires additional development.

## Financial ledger — double writes RESOLVED 2026-10-03

`server/src/services/ledger.js` (`createTransaction`) provides idempotency protection and currency stamping. A 2026-09-16 audit counted 18 raw `Transaction.create()` sites; the 2026-09-17 migrations covered the admin balance, bank approve, bet win settlement, promotion claim and the crypto/vip/referral/agent/in-house/Igames sites listed in the changelog. A 2026-10-03 re-check found that several of those still wrote a raw `Transaction.create()` row **and** a `createTransaction()` row for the same event (crypto withdrawal reject, VIP cashback/level-up, referral and agent commissions, Igames session close). PR #132 removed the raw writes: each event now produces one idempotent ledger row (`server/test/ledger-singleWrite.test.js`, `igamesSessionLedger.test.js`). `routes/crypto.js` was already single-write (only comments mention the old call). `vip.js` also lacked a `getIO` import, which made `payCashback` throw; fixed.

Duplicate protection for commissions/cashback now derives its key from the source event: `payReferralCommission`, `payCashback` and `payAgentCommission` accept `sourceId`, build the idempotency key from it and check for an existing transaction **before** touching the balance. All callers now pass it: the in-house `CasinoRound` post-save hook (core), sports settlement (`sourceId: bet._id`) and Igames session close (`sourceId: session._id`). The add-on fixes were written on 2026-10-03 but reached `bet` (and the deploy) only on 2026-10-08, when the submodule pointers were updated. Callers that omit `sourceId` still get one payout per call.

**Historic duplicates (rows written twice before the fix) are not removed automatically.** `node server/scripts/ledger-dedupe.mjs` previews them (default, writes nothing); `--commit` archives each removed row in `transactions_dedupe_archive` and re-points `ReferralCommission.transactionId`, `relatedTransactionId` and ChatRain references to the kept row. A pair is a key-less raw row plus an idempotency-keyed row with identical `userId`, `type`, `amount`, `balanceBefore`, `balanceAfter` created within 5 s of each other (the same balance transition cannot occur in two real operations); single keyed rows are never touched. For a pending crypto withdrawal where an admin already processed one copy, the processed row is kept and the stale pending one removed, so it cannot be approved (second USDT send) or rejected (second refund) again. Tests: `server/test/ledgerDedupe.test.js`.

Admin balance adjustment — RESOLVED 2026-10-08: `PATCH /api/admin/users/:id/balance` accepts a client-generated `requestId`; a repeated request with the same id returns the first result without touching the balance, and the balance, ledger row and bonus wagering record are written in one DB transaction (`server/test/admin-update-balance.test.js`). Callers that omit `requestId` still get a separate operation per call.

## RG daily/weekly/monthly limit tracking — RESOLVED 2026-09-17

`server/src/services/responsibleGaming.js`'s `updateDailyStats()` was dead code (never called) as of the last pass. It is now wired into all major channels:

- **Deposit tracking:** `bank.js approve`, `crypto.js check-deposit` auto-credit, `admin.js approveCryptoDeposit` — all call `updateDailyStats(userId, 'deposit', amount)` after successful deposit
- **Limit enforcement inside the money transaction (2026-10-12):** the demo-only instant deposit (`POST /api/transactions/deposit`, off unless `DEMO_INSTANT_DEPOSIT=true`) and sports bets (`POST /api/bets`) check the RG limit and increment the counters in the same DB transaction as the balance change (`enforceAndRecordInTransaction`), so concurrent requests cannot exceed a limit. The other channels (bank/crypto/Slikair deposit approval, in-house and Igames debits) still check before and count after the money movement: concurrent requests on those channels can overshoot a limit by the amounts in flight.
- **Wager tracking:** `bets.js` (sports, inside the transaction), `premium/inhouse-provider/inhouseProviderProxy.js` debit (in-house games), `premium/igames/igames.js` bet callback, after its transaction commits (Igames; only while the player has an open Igames session, so rounds the provider reports after the close are not counted) — all call `updateDailyStats(userId, 'wager', amount)`
- **Loss tracking:** `premium/betting/settlement.js` (sports), `premium/inhouse-provider/inhouseProviderProxy.js` settle (in-house games) — calls `updateDailyStats(userId, 'loss', bet - payout)` when payout < bet
- **Atomic reset:** `updateDailyStats` uses atomic conditional `$set` period-resets + a single `$inc` (safe under concurrent requests)
- **Weekly/monthly buckets:** `weeklyStats`/`monthlyStats` on the User model, exposed in player UI via period selector
- **Player UI:** `ResponsibleGaming.jsx` now supports daily/weekly/monthly period selection, limit removal (0 value), and shows all period stats
- **RG audit:** `restrictAccount`/`liftRestriction` now write to `AuditLog` with `category: 'responsible_gaming'`

**Igames loss tracking — RESOLVED (verified 2026-10-03):** the Igames callback has no explicit "round result" event, so `premium/igames/igames.js` counts every Bet as a full loss first (`updateDailyStats(..., 'loss', amount)`), subtracts it again when the matching Win arrives (`handleIgamesWin`) and reverses both wager and loss on BetCancel (`handleIgamesBetCancel`). Net loss therefore converges to the real value without an extra provider signal.

## Money movement concurrency — RESOLVED 2026-10-12

Every balance change goes through one of two safe shapes: inside a DB transaction (`withTransactionRetry`, jittered retries) or as a single atomic update (`adjustBalance` in `server/src/services/ledger.js`: server-side `balance + delta`, rounded to 2 decimals, optional "only if the balance covers it" guard). Read-modify-`save()` outside a transaction is no longer used for balances. Inside a transaction, `createTransaction` throws `DUPLICATE_TRANSACTION` instead of returning an existing ledger row with the same `idempotencyKey`, so a concurrent duplicate rolls back its balance change. Status changes that release money (bank/crypto approve and reject, Slikair payin credit, referral commission approval, bonus forfeit, VIP level reward) are conditional atomic claims, so only one of two parallel requests wins. Igames callbacks are de-duplicated by a persistent unique key (`round_id` + transaction type) instead of an in-memory map. Covered by `server/test/moneyConcurrency.test.js` (17), `cryptoWithdrawConcurrency.test.js` (4) and `rgConcurrency.test.js` (15).

KYC: see the withdrawal gate policy in [`docs/providers/local-kyc.md`](../providers/local-kyc.md) (an unreadable module/licence state now stops withdrawals by default instead of silently skipping KYC).

What remains:
- **Bank withdrawals are not reserved at request time** (moot since 2026-12-15: players can no longer create bank requests). The balance is checked when the player creates the request and again (atomically) when the admin approves it; if the player spent it in between, approval answers `409 INSUFFICIENT_BALANCE`.
- **Unknown transfer results — crypto resolved, Igames remains.** Crypto withdrawals record the signed transaction's ID before broadcasting and are reconciled against the chain (`services/cryptoWithdrawal.js`, job every minute; admin **Verify on chain**): success → `completed`; contract failure, explicit broadcast rejection, or still absent after the transaction's expiration + 2 minutes → automatic withdrawal refunded / approved withdrawal back to `pending`. A withdrawal that has no recorded transaction ID (crash before it was written) asks for manual review after 10 minutes; the admin checks the chain and marks it sent (txHash) or not sent. An Igames launch whose deposit answer is unknown (network error, timeout, 5xx) is no longer refunded at once: the player gets `502 IGAMES_DEPOSIT_PENDING` and the reconcile job decides after 5 minutes from two equal provider balance reads against the balance read just before the deposit (arrived → session continues; not arrived → refunded; anything else → flagged for staff). The player cannot relaunch or close that game until it is decided (about 5–10 minutes). A refunded launch whose deposit still reaches the provider later is withdrawn back automatically only when the launch request itself sees the late success (and flagged for staff when that withdrawal fails); otherwise it is caught as `possible_stray_deposit` at the player's next close, or as `needs_review` in the staff sweep, until staff mark it recovered (refunded launches older than 30 days are no longer checked).
- **Igames late rounds and the settle cap.** Since the casino money stays at the provider during a session, a round the provider reports after the close credits nothing on the platform: it is collected only by the player's next launch and close (withdraw-all), or by the staff bulk sweep; a player who never returns leaves it at the provider. Money left at the provider before this model was deployed was already credited by the old callbacks and must not be swept (operator step in the runbook). The staff `settle` cap on a flagged session (transfer + the larger of the winning rounds and the provider-confirmed withdrawn amount) ignores losing rounds, so for a long session it is far above the real balance: it stops gross errors only, the provider statement remains the check.
- **Side effects inside transactions.** Deposit/withdrawal mails and SMS are triggered from `createTransaction`; if the surrounding transaction later rolls back, the notification may already be on its way.

## RG audit log — RESOLVED 2026-09-17

`getResponsibleGamingAudit` now queries the real `AuditLog` service with `category: 'responsible_gaming'`. The `restrictAccount` and `liftRestriction` functions now write `AuditLog` entries with `action: 'RESPONSIBLE_GAMING_RESTRICT'` and `'RESPONSIBLE_GAMING_LIFT'` respectively, and the `actorUsername` field is populated with the admin's ID. Audit log entries are written with `.catch()` to avoid breaking the main operation on audit failure.

## Bonus expiry — RESOLVED 2026-10-03

Expiry used to set the `BonusWagering` record to `expired` (lazily, on the next settled stake) without touching `balance`; because the lock counts only `active` records, the whole bonus became withdrawable without the wagering requirement (reproduced on the old code: 100 real + 100 bonus → 200 withdrawable). A player who never bet again stayed locked forever. Now `expireWagering()` (`server/src/services/wagering.js`) applies the same rule as a player's forfeit — the unwagered share is taken back, never below a zero balance — inside one DB transaction with an idempotent `bonus_forfeit` ledger row (`bonus_expire_<wageringId>`). Expiry is processed before every lock/withdrawable calculation and hourly by `server/src/jobs/bonusExpiry.js`. Details: [10 — Bonus and Wagering](10-bonus-ve-cevrim.md#when-a-bonus-expires). Tests: `server/test/bonusExpiry.test.js`.

## Demo data seed users — RESOLVED 2026-10-03

Seed users used to share one password published in the source (`SeedUser1234!`) while holding positive balances, and the ones back-dated before `EMAIL_VERIFICATION_CUTOFF` could log in — with automatic crypto withdrawals below `requireApprovalAbove`, real hot-wallet funds were at risk. Now: login rejects `isSeed` accounts with the same response as a wrong password (`LoginAttempt.failReason: 'seed_account'`), `requireAuth` and `/auth/refresh` reject them too (existing tokens stop working), the generator writes a random, never-stored password hash per load, and migration `0003_rotate_seed_passwords` (run with `node server/scripts/migrate.js`; not applied automatically) replaces existing seed passwords and bumps their `tokenVersion`. Tests: `server/test/demoSeedSecurity.test.js`. Seed data is still counted in Dashboard/Analytics — clear it before reporting real numbers.

## Panel-created admins without a role — RESOLVED 2026-10-03

An admin created from **Admin → Users** without picking a role was stored with `roles: []`. `userHasPermission()` does not treat `role: 'admin'` alone as sufficient, so that admin got `403 Yetki yok` on every granular permission (e.g. `GET /api/admin/activity` behind the Dashboard feed) until the next server restart, when `migrateOrphanedAdminRoles()` promoted them to `super_admin`. `createUser` now assigns the built-in `admin` role (all permissions except role management) at creation time. Test: `server/test/adminDefaultRole.test.js`.

## Admin list endpoints `limit` cap — RESOLVED

`GET /api/admin/agents` and `GET /api/admin/reconciliation/jobs` / `jobs/:id/items` now clamp `page >= 1` and `limit` to 1-100 (default 20); `?limit=1000000` returns at most 100 rows. The activity feed and casino-reward grants were already capped at 100.

## Casino rewards — provider behaviour not yet confirmed

Freeround/bonus-call grants (2026-10-02) rely on four undocumented provider points: `expirationDate` unit (assumed seconds), the meaning of the required `win` field (sent as 0), whether `freeround/create` returns an id (without it the freeround cannot be cancelled from the panel), and freeround winnings not being attributable (`winTotal` stays empty). Each is isolated in one constant/helper; verify against the stored `providerResponse` after the first live grant. Details are in the Casino Content add-on's own documentation.

## Socket rooms trusted the client's user id — RESOLVED 2026-10-03

The main Socket.IO namespace has no handshake authentication (it also serves anonymous visitors: online counter, odds). `subscribe:user` and `subscribe:admin` used to join rooms based on the `userId` **the client sent**: anyone knowing an admin's id could join `role:admin` and receive every `activity:new`/`activity:update` (usernames and deposit/withdrawal amounts), KYC and queue-counter events; any player's id gave access to that player's `user:<id>` events (balance updates). Both events now require the access token in the payload (`{ token }`, sent by `client/src/store/authStore.js`); the server joins only the room of the token's user, and `role:admin` only if that user is an admin in the DB (and not a demo-data account). Test: `server/test/socketRoomAuth.test.js` (the old code fails 3 of 4).

## Demo bots, fake winners and demo data are single-mode only

Since İP-7 the demo machinery never runs under `TENANCY_MODE=multi`. The effective demo flags (`getDemoFlags()` in `server/src/config/tenancy.js`) are all `false` in multi mode whatever is written in `.env`, so `startDemoJobs()` starts nothing even if `DEMO_BOTS`, `DEMO_FAKE_WINNERS` or `DEMO_DATA` is accidentally set to `true`; `GET /api/admin/demo-flags` reports them off and the `/api/admin/bots*`, `/api/admin/fake-winners` and `/api/admin/demo-data/*` endpoints answer `404 DEMO_FEATURE_DISABLED`. The bot scheduler carries its own guard as well: `runBotSchedulerForTenant()` returns without running in multi mode, and start-up already refuses to run `TENANCY_MODE=multi` with any `DEMO_*` flag set to `true`. There is no per-tenant switch to enable them; a multi-tenant installation has no demo players, simulated winners or demo activity, and `TenantDailyStat` leaves such activity out of its totals in any mode.

## Multi-brand data isolation — not enforced

`server/src/services/multiBrand.js` provides brand CRUD and domain lookup. The risk subsystem supports `brandScope` filtering. However, **core business models** (`User`, `Transaction`, `Bet`, `CasinoRound`, `Agent`) have **no `brandId` field**. The system operates as a single-brand deployment. If a second brand is deployed with separate user pools, `brandId` must be added to core models before data isolation can be enforced.

## Sumsub webhook timestamp — RESOLVED 2026-09-17

`server/src/routes/sumsubWebhook.js` previously validated the `x-app-timestamp` header only if present. A missing header now returns `401 Missing timestamp header` — the existing age check (reject if older than 5 minutes) is unchanged. Verified with a real HTTP-level test (`server/test/sumsub.test.js`, a real `express()` app on an ephemeral port).

## Slikair payment gateway — sandbox only, no live KYB

`server/src/services/slikairService.js` / `server/src/controllers/slikairController.js` / `server/src/routes/slikair.js` (merged 2026-09-17) provide a full deposit gateway integration — user deposit initiation, payin/payout webhook processing, admin payment/payout views (`client/src/pages/admin/SlikairPayments.jsx`), and ledger integration via `createTransaction()`.

**Chargeback data is now a real source:** verified Slikair `chargeback`
notifications reverse the original credited deposit once, may take a player
balance negative, and enter `TenantDailyStat.chargebacks`/`chargebackCount`.
Refunds remain separate from chargebacks. Slikair provides no chargeback fee,
so use a separately labelled `per_chargeback` NGR cost only when the
operator's PSP contract supplies it. `providerFees` is instead populated from
the casino provider contract schedules; their monthly minimum is stored for
invoicing but is not applied by the daily aggregation.

**The integration only works against Slikair sandbox credentials.** Accepting real, live payments requires KYB (company documents, gaming license) with Slikair plus commercial pricing negotiation — **neither has been completed**. The code path is production-ready; the underlying merchant account is not. Do not enable this in production until the sandbox `SLIKAIR_MERCHANT_ID`/`SLIKAIR_MERCHANT_TOKEN`/`SLIKAIR_SITE_ID` are swapped for real, live-approved credentials.

Two related production incidents were fixed the same day this was merged: `getWebhookUrl()` defaulted to a non-existent `api.vip90.bet` subdomain (NXDOMAIN — webhooks could never reach the server) and the `uuid` package was used but never declared in `server/package.json`, crash-looping the server in production (`Cannot find package 'uuid'`, 60+ systemd restarts) until it was replaced with `node:crypto`'s built-in `randomUUID()`. `server/src/server.js` also gained global `unhandledRejection`/`uncaughtException` handlers as an independent hardening fix found the same day.

**Webhook signature is NOT verified — mitigated by cross-verification (commit `9abead7`, present in the code as of 2026-10-03):** the webhook endpoints (`/api/slikair/webhook/payin`, `/payout`) receive no signature/HMAC from Slikair (not documented anywhere by Slikair, OpenAPI spec marks the notification endpoints `security: []`); `SLIKAIR_WEBHOOK_SECRET` exists in the config but no code verifies anything with it. The protection is therefore not a signature check: Instead, `handlePayinWebhook`/`handlePayoutWebhook` now cross-verify every webhook claiming `succeeded` against Slikair's own `/payment/get-status` (`/payouts/get-status`) API — a merchant-credentialed server-to-server call a forged webhook cannot spoof — checking status **and** amount/currency match before crediting. On a mismatch the payment is left in `processing` (never written as `succeeded`, so a later genuine webhook is not silently swallowed by the idempotency check) and logged via `errorLogger.critical` for admin review. Previously, anyone who knew a valid `payin_id` (e.g. from their own real deposit attempt) could POST a forged "succeeded" webhook and be credited without ever paying. The residual risk is that the endpoints stay unauthenticated (anyone can trigger a get-status call and fill the critical-error log), and that the protection depends entirely on Slikair's get-status API being reachable and correct.

**Deposit risk check — RESOLVED 2026-10-03:** `POST /api/slikair/deposit` now runs `enforceRiskCheck('deposit')` (order: module gate, auth, validation, risk check, controller — same as the bank deposit; `server/src/routes/slikair.js`, `server/test/slikairDepositRisk.test.js`). There is still no player withdrawal endpoint for Slikair (admin payout only), so the KYC withdrawal gate does not apply to it.

## Reconciliation — one real channel (crypto, via TronGrid), two still stubbed (bank, Slikair)

`client/src/pages/admin/Reconciliation.jsx` (added 2026-09-17) provides job creation, starting a job, reviewing/resolving items. The backend (model/service/controller/routes) already existed and is fully wired. What an operator should know before relying on this:

- **`cryptoDeposit` job type — RESOLVED 2026-09-18, real external source.** TRC20/USDT deposits are already public on-chain, so no third-party integrator was needed — `controllers/reconciliation.js`'s `fetchCryptoExternalRecords()` derives every crypto-depositing user's TRON address (`User.cryptoDepositIndex` → `deriveDepositAddress()`) and queries TronGrid's own `fetchIncomingUSDT()` (the same function `POST /api/crypto/check-deposit` already uses) for each one, filtered to the job's `dateRange`. Internal side compares against `CryptoDeposit` (not `Transaction` — its `usdtAmount` is in USDT, matching TronGrid's units directly, so no TRY-conversion-rate drift can cause a false mismatch), keyed by `txHash`. Because TronGrid has no per-address batch endpoint, one request is made per address; `CRYPTO_ADDRESS_FETCH_CAP = 300` fails the job loudly (not a silent truncation) if the crypto user base exceeds that in one job, matching the existing `INTERNAL_FETCH_CAP` safety pattern. A per-address TronGrid failure is skipped and logged via `errorLogger.critical('reconciliation_crypto_fetch_partial', ...)` rather than failing the whole job — but that means the job's `missing_internally` count can undercount if any address failed; check the critical-error log before treating a `cryptoDeposit` job's summary as complete. This is also the first channel where "missing internally" is a real, actionable signal: an on-chain deposit for which `check-deposit` was never triggered by the user (money arrived, nobody claimed it) now surfaces as `missing_internally` instead of being invisible. Tests: `server/test/reconciliation.test.js` (new, 6 tests — normalization, date-range filtering, partial-failure resilience, the 300-address cap, and full matched/amount-mismatch/missing-internally/status-mismatch classification via `reconciliationService.startReconciliationJob`).
- **Bank and Slikair channels — still a stub, no integrator yet.** `startJob`'s fetcher falls back to `mockFetchExternal = async () => []` for every job type other than `cryptoDeposit`. Every non-crypto job you start today will still report 100% of internal records as "missing externally." A 2026-09-17 research pass into real sources for these two channels found:
  - **Bank**: bank transfer was removed as a player payment method on 2026-12-15, so there is no new bank activity to reconcile; jobs over older bank requests still have no external source.
  - **Slikair does not fill this gap either.** Slikair (see below) is a payment gateway providing one deposit channel (card/crypto/open-banking); it is not a reconciliation/settlement-feed source, and needs its own gap closed separately: its public OpenAPI spec documents only `payment/create`, `payment/get-status`, `payouts/create`, `payouts/get-status` — no bulk transaction list or settlement-report endpoint. Their dashboard ("Pulse"/"Insights") appears to offer this only as a UI export, not an API. Closing this channel means asking Slikair's account team for a settlement-report API or SFTP feed (a normal ask for PSPs), not something discoverable from their published docs.
- **Date range is now required when creating a job** (added 2026-09-17, after a job created without one was found to trigger an unconstrained fetch of an entire collection) — plus a 5,000-record hard cap as a second safety layer. A job whose match exceeds the cap fails loudly with an explanatory error rather than silently reconciling a truncated set.
- A resolve action's outcome (`resolved`/`dismissed`/`escalated`) is stored in a separate `resolutionStatus` field, not the item's diagnostic `status` field (which classifies *what kind* of discrepancy it is — `matched`/`missing_internally`/`amount_mismatch`/etc). This split was added 2026-09-17 after the two were found merged into one field, which made every resolve action fail with a validation error.


## In-house game compliance audit (2026-10-08)

The money and compliance chain for 13 in-house games (`server/src/premium/inhouse-provider`)
was audited end to end on 2026-10-08. The items below were **fixed**; unresolved
items remain "still open" and require an operator decision.

### Resolved

- **The 18+ gate was never enforced — RESOLVED.** The `User.ageConfirmedAt` and
  `ageVerifiedAt` fields existed in the schema, but were **never written**
  (registration wrote only `acceptedTermsAt`/`acceptedKvkkAt`), and no endpoint
  checked them; the 18+ declaration was only a client-side checkbox.
  `server/src/middleware/ageGate.js` now runs as `enforceAgeGate()` on the
  `/api/inhouse-provider` (`/launch`) and `/api/igames` mounts: an account
  without a record receives `403 AGE_CONFIRMATION_REQUIRED`, the client shows
  `client/src/components/games/AgeGateScreen.jsx` with one click (one handler
  in the platform API client, `client/src/services/ageGate.js`, for every
  launch including module clients': confirm → the launch is retried once; a
  `422` is shown and retries nothing; a second `403` is not asked again), and
  `POST /api/auth/age-confirm` (`requireAuth`) writes the record. If the date
  of birth proves the user is over 18, `ageVerifiedAt` is also written; if it
  proves the user is under 18, no record is written (`422 AGE_NOT_ELIGILE`).
  For clients that send `ageConfirmed: true` during registration,
  `ageConfirmedAt` is written directly during `User.create` (it was never
  written before). **No migration:** the fields already existed in the schema
  but were not populated; older accounts can proceed after confirming once.
  To see the user count, run `node server/scripts/inhouse-audit-report.mjs` (R7).
  **Correction (2026-12-22):** until then the gate did not actually run on a
  launch. The mounted routers authenticate inside, per route, so the gate in
  front of them saw no `req.user` and let every launch through. CORE now
  authenticates the launch routes (`GAME_LAUNCH_ROUTES`:
  `POST /api/igames/game/launch`, `POST /api/inhouse-provider/launch`) in front
  of the gate (`server/src/middleware/routeAuth.js`, once per request); an
  anonymous launch still answers `401`. Only the launch is gated: closing a game,
  reading the open session, the catalogue and the provider's HMAC-signed
  callback are not authenticated by CORE and never see the gate.
- **Responsible-gaming limits were not measured on every round — RESOLVED.**
  `enforceResponsibleGaming` ran only at the `/launch` endpoint
  (`action: 'play'`), so a player could continue betting on in-house games in
  the same session even after **reaching** their daily loss limit.
  `server/src/middleware/inhouseRoundLimits.js` now calls
  `checkPlayerEligibility(userId, 'bet', { amount })` on every round in the
  `/callback` **debit** body; `RESTRICT`/`BLOCK` → `403 { approved:false, reason }`
  (the engine produces `BET_REJECTED`, with no retry, and no money has moved).
  `settle`/`balance` bodies are not checked, so the acceptance/payout path
  remains open. Because `updateDailyStats` already writes `wager` on every
  debit, the limit data accumulates round by round.
- **`sessionTimeoutMin` was never read — RESOLVED.** `setSessionLimit()` /
  `PUT /api/users/limits` wrote the field, but **no code read it**: the
  player's self-imposed session limit was silently not enforced.
  `server/src/models/InhousePlaySession.js` + `server/src/services/inhouseSession.js`
  now enforce the session cap server-side: `enforceInhouseSessionLimit()`
  starts/continues a session at `/launch` and checks the cap on every round at
  `/callback` debit. **Cap: the player's own limit wins if set; otherwise
  `INHOUSE_SESSION_MAX_MINUTES` (default 120 minutes) applies**; it is clamped
  to 5–1440 minutes. When the cap is exceeded, the session closes with
  `closeReason: 'max_duration'`, and a new launch starts a new session. Session
  recording is fail-open (game flow does not stop if Mongo is down); limit
  resolution falls back to the platform default on a DB error.
  Until 2026-12-22 the session was not actually begun at `/launch` (the layer
  saw an anonymous launch, see the 18+ correction above); it is now, after the
  18+ gate and the geo-block, so a refused launch begins no session.
  **Checking only launch was insufficient:** long-lived socket games such as
  crash/roulette can remain open without the player leaving the screen; only
  checking every round imposes a real limit. The round counter (`rounds`,
  `totalBet`) is input to the audit report.
- **There was no independent audit report — RESOLVED.** Money movements were
  spread across four collections (`ProviderRound`, `Transaction`, `CasinoRound`,
  `InhouseCallbackReceipt`) with no single comparative output.
  `node server/scripts/inhouse-audit-report.mjs` (read-only, `--days`, `--out`,
  `--strict`) reports R1–R7: no ledger `bet` `Transaction` for a settled round,
  an unknown round in the ledger, no `win` `Transaction` for a `payout>0` round
  (lost payout), round-count difference by game, pending outbox, a session over
  the cap, and an account with no 18+ record.
  **Deliberate limitation:** because `CasinoRound` does not retain `roundId`,
  R4 is round-count and aggregate based; the durable join key is
  `Transaction.note = inhouse:<gameId>:<roundId>`. Full row-level auditing
  requires adding `roundId` to `CasinoRound` — a schema change left as a
  separate work item.
- **In-house games had no e2e coverage — RESOLVED.**
  `tests/e2e/specs/inhouse-game.spec.js` verifies end to end that the 18+ gate
  reaches the client (launch 403 → confirmation screen →
  `POST /auth/age-confirm` → retry launch → iframe), that the insufficient-
  balance screen is not broken, and that an unknown game path returns a real
  404. The provider response is simulated with `page.route`; **no real money
  movement is run** (deliberately, in the test DB).
- **The 13th game (videopoker) was not shown in the lobby — RESOLVED.**
  `HomePage.jsx`'s `INHOUSE_GAMES` list had 12 games; `videopoker` was
  accessible only directly at the `/games/videopoker` route (the route already
  existed in `App.jsx`).

### Still open (operator/legal decision or submodule work)

- **There is no KYC gate for casino launch/bet.**
  `server/src/middleware/kycGate.js` blocks only **withdrawal** and explicitly
  says "deposits and games do not pass through this gate"; `enforceRiskCheck`
  is attached only to `/launch`. Making KYC mandatory for casino launch is a
  **product-policy change** (licensing/jurisdiction and KYC-provider cost). If
  decided: add `requireKycForPlay` to `kycGate.js` and mount it (the mechanism
  is not ready and was deliberately not written, to avoid leaving unused code
  that will never be run).
- **The geo-block covers few CORE routes.** A configurable geo-block exists
  (compliance policy `geoBlock` + `blockedCountries`, [14 — Compliance
  Policy](14-compliance-policy.md#geo-block)). In CORE it gates sign-up (email,
  Google, Telegram, wallet: only when an account would be created),
  `/api/transactions/deposit` and the player game launches (casino aggregator,
  in-house provider); product modules gate their own routes. Bets and the other
  deposit routes (`/api/bank/deposit`, Slikair, crypto) are not geo-gated.
  Without a trusted Cloudflare header the country comes from the local GeoIP
  database when `GEOIP_DB_PATH` is set, and is unknown otherwise; the country
  database has no regions. No blocked-country list ships: it is a legal decision
  and must not be invented.
- **Wallet screening of TRC20 crypto needs a TRON-capable provider to
  actually screen.** Wallet screening ([14 — Compliance Policy](14-compliance-policy.md#tron-trc20),
  off by default) defaults in production to the Chainalysis Sanctions Oracle,
  which answers EVM addresses only; CORE's crypto routes are TRC20. Without a
  TRON-capable provider (Chainalysis API, TRM, Elliptic) TRON addresses are not
  screened: by default (`walletScreening.tron: monitor`) each is recorded as
  `SCREENING_UNSUPPORTED_CHAIN` and let through. `tron: enforce` can only be
  chosen with a TRON-capable provider; a policy stored before that rule existed
  that enforces screening without one still answers
  `503 SCREENING_UNAVAILABLE` for every TRON request (the admin screening
  settings view and the admin panel's Compliance → Wallet screening tab warn).
  The vendors' TRON coverage is declared from their documentation and must be
  confirmed with the vendor before go-live (see the go-live checklist in
  [12](12-cok-operator.md#go-live-checklist)). A deposit held by screening
  (`screening_held`) is released or returned by finance staff (Wallet →
  Screening holds); returning it records the decision only, sending the USDT
  back on chain is the operator's own step.
- **Modulo bias in the RNG (submodule).** `engine/provablyFair.js` samples its
  HMAC output with `hash % n` → modulo bias. The correct method is **rejection
  sampling** (draw again if outside the remaining range). The same fix must be
  made client-side in `game-host/src/utils/verifyRound.js`, otherwise the
  player's own client will reject the "fair game" verification again. Because
  this is in the money path, make the change in the `vip90-bet-inhouse`
  submodule in a separate PR.
- **There is no session cap in the engine (submodule).** `instantGameEngine`/
  `crash`/`roulette` retain sessions in server memory (`Map`); it is process-
  local and unlimited. The platform-side cap rejects every round, but the
  engine's own session does not close (the socket remains open and new bets
  are rejected). A persistent/hard limit is submodule work.
- **There is no independent RTP/RNG audit report (submodule).** Under `math/`
  there is a simulator only for blackjack and videopoker; no publishable RTP
  table + RNG audit is produced for all 13 games. `math/` is in the submodule.
- **The `Bet` model does not retain one record per round (submodule).**
  In-house rounds are written to `CasinoRound`, not `Bet`; the player "bet
  history" screen uses a separate path for in-house games.

## Multi-operator operating limits

- The central multi-operator installation assumes a single Node process up to the İP-10 scaling thresholds; cross-process cache/job coordination is outside this release's scope.
- Capacity measurement (İP-10a) runs in both modes: the server samples every 10 seconds and retains 15-minute windows (90 days). Thresholds: socket p95 > 2000, event-loop p99 > 100 ms, CPU avg. > 70%; CPU is "exceeded" after at least three windows exceed the threshold in the last seven days. 70% of a threshold is considered "approaching." The result appears in the `capacity` field of `GET /api/health/status`; in multi mode, the "Capacity Measurement" card in the platform console and `GET /api/platform/system/capacity` show the same evaluation. A process identity (`host`, `pid`) is retained per measurement window; if multiple processes run, their windows are evaluated separately. Thresholds can be changed with `CAPACITY_SOCKETS_P95`, `CAPACITY_EVENT_LOOP_P99_MS`, and `CAPACITY_CPU_PCT`.
- In the partner view, `TenantDailyStat` is a daily aggregate, not raw player events or a real-time stream; cells with `activePlayers < 5` are hidden.
- `chargebacks` / `chargebackCount` are populated from Slikair's verified `chargeback` notifications; another payment provider's chargebacks are not yet read. `providerFees` comes from the GGR rate in provider contract schedules; the daily fee is zero for negative provider GGR, and the monthly minimum fee is retained only for information. Slikair does not report a chargeback fee; the fee is entered as a fixed `per_chargeback` deduction. Refunds (`deposit_refund`, `refund`) and ledger reversal records (`reversal`) are not chargebacks.
- NGR fixed deductions support only a daily period; the NGR version used by issued/settled statements cannot be changed, and a new version must be created.
- A Partner Grant lasts at most 90 days. A platform write exception can be granted only by the Platform Owner and lasts at most 24 hours.

## Runtime dependency audit (`npm audit --omit=dev`)

Last triaged: 2026-12-22. Root, `client` and `console` report **0** runtime advisories (`@capacitor/cli` and `jsdom` are build/test tools in `devDependencies`). In `server`, three advisories remain because their only upstream patches are breaking major versions:

- **`mongodb` (`6.22.0`, via `mongoose@8.24.15`) — critical `GHSA-qmhq-mh7j-xr7c` (`>=3.3.3 <7.8.0`, SRV validation) and moderate `GHSA-c5cf-gf4q-92vj` (`>=6.7.0 <7.9.0`, OIDC):** `mongoose@8.x` requires the `mongodb` v6 driver (`bson@^6.10.4`); `mongodb@6.22.0` resolves the high timeout-isolation advisory (`GHSA-77w5-j825-v4qm`), but the SRV and OIDC fixes exist only in `mongodb@7.8+` / `mongoose@9.x`. Upgrading CORE to `mongoose@9` removes callback `next()` from `pre` middleware hooks, which breaks both CORE hooks and downstream product modules that share CORE's Mongoose instance; it requires a coordinated major upgrade across CORE and its modules.
  - **Scope and mitigation:** `GHSA-qmhq-mh7j-xr7c` applies only when `MONGODB_URI` uses `mongodb+srv://` (DNS SRV lookup). Standard `mongodb://host:port/...?replicaSet=...` URIs (Docker Compose and self-hosted replica sets) never run SRV resolution. Operators connecting to a managed cluster (such as Atlas) should use the explicit non-SRV `mongodb://` seed-list URI until the Mongoose 9 migration lands. `GHSA-c5cf-gf4q-92vj` is unreachable: CORE does not configure MongoDB OIDC authentication.
  - Because `npm audit --omit=dev` still reports `mongodb`/`mongoose` as critical in `server`, the CI `audit` job in `.github/workflows/ci.yml` remains report-only until the Mongoose 9 upgrade removes them.
- **`zod` (`3.25.76`) — high `GHSA-mrhx-c7xc-m3w5` (`<4.6.6`, memory exhaustion on oversized constrained collections):** patched only in `zod@4.6.6+` (breaking major upgrade across ~30 validator modules and add-ons; the associated CVE-2023-54404 was rejected by its CNA as dependent on application payload limits).
  - **Why it does not apply in CORE:** `server/src/app.js` applies `express.json({ limit: '10kb' })` globally (with explicit `100kb`, `1mb`, and `6mb` caps only on Sumsub webhook and authenticated admin branding/pages routes) before `validate()` runs, so oversized payloads are rejected with `413` by `body-parser` before reaching Zod.
