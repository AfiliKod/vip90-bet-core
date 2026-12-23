# Admin Operations Tools — Activity Feed, Demo Data, Casino Rewards

## 1.2.0 Tenant-Admin Operations

- **Partner grant:** A tenant administrator can view (`admin:partner-grants:read`), grant, or revoke (`admin:partner-grants:write`) partner grants with a reason, scope, and maximum duration of 90 days. Scopes are `players:read`, `players:pii`, `finance:read`, `reports:raw`, `support:write`, `players:status:write`, and `promotions:assign`. Creation, revocation, and use are written to AuditLog; a partner cannot grant access to itself.
- **Slikair refund/chargeback:** The payment view shows verified `refunded`/`chargeback` events. Core matches the notification to the provider's status, amount, and currency response; a refund creates a `deposit_refund` ledger row and a chargeback creates a `chargeback` row. A chargeback opens a `PSP_CHARGEBACK` risk finding; authorised risk staff review, resolve, or dismiss it in the Risk screen. The same payment is never debited twice.
- **Negative balance:** A chargeback can make a balance negative; balance-sufficiency checks reject new bets and withdrawals, and finance activity must be reviewed until the debt is settled.
- **2FA and write restriction:** Staff 2FA is mandatory in multi mode. Platform staff are read-only on tenant routes by default; only the Platform Owner can grant a justified, audited write grant for at most 24 hours.
- **Brand, legal entity, and PWA:** Site name/colours come from tenant settings and the legal entity comes from the Tenant record. `/manifest.webmanifest` produces the requesting operator's installed-app name and main colour. When the site name is empty, the server uses the tenant name, and when that is the placeholder name (`Default`) of the automatically created default tenant, it uses the installation host; the tab title, PWA name, and email sender name use the same rule.
- **Capacity:** The status page's `capacity` field and console card show the latest 15-minute socket p95, event-loop p99, and CPU average. `approaching` means observe/plan and `exceeded` means infrastructure intervention; there is no auto-scaling.

_Last verified: 2026-10-02 against `server/src/routes/admin.js`, `server/src/controllers/admin.js`, `server/src/services/activityFeed.js`, `server/src/services/demoData/`, `server/src/services/casinoPromo/`._

Three admin-panel tools added between 2026-09-22 and 2026-10-02. Each section covers what the tool does, which permission it needs, its endpoints, and what to watch out for.

Internal plan/design documents are not published to this repository; the implementation is
readable at the code paths below.

| Tool | Panel location | Permission | Implementation |
|---|---|---|---|
| Live activity feed | `/admin` (Dashboard) | `admin:activity:read` | `server/src/services/activityFeed.js`, `client/src/pages/admin/components/ActivityFeed.jsx` |
| Demo data | `/admin/demo-data` (sidebar group "Demo & Simulation") | `admin:demo-data:manage` | `server/src/services/demoData/` |
| Casino rewards (bonus call + freeround) | `/admin/igames?tab=bonus` | `admin:casino:read` (view), `admin:casino:bonus` (grant/cancel) | `server/src/services/casinoPromo/` |

Permissions are assigned under **Admin → Roles**. New permission keys such as `admin:activity:read` and `admin:demo-data:manage` are inserted into existing installations idempotently by `syncMissingPermissions()` (`server/src/services/permissions.js`), which also attaches them to the `super_admin` and `admin` roles.

---

## Live activity feed

The Dashboard's "Recent Activity" widget (`client/src/pages/admin/components/ActivityFeed.jsx`) shows what players are doing as it happens: money in and out, bets, in-house game sessions, KYC submissions and security events. It replaced the earlier AuditLog-based widget, which showed admin actions rather than player activity.

### Event types

Events are stored in `ActivityEvent` (`server/src/models/ActivityEvent.js`) and **deleted after 30 days** by a TTL index.

| `type` | Written by | When |
|---|---|---|
| `deposit`, `withdraw` | `createTransaction()` (`server/src/services/ledger.js`) | Any ledger entry whose `type` is exactly `deposit` or `withdraw` (bank approval, Slikair, the simple transactions route). Crypto entries use `crypto_deposit` / `crypto_withdraw` and **do not** appear. |
| `bet_placed`, `bet_settled` | `Bet` post-save hook (`server/src/models/Bet.js`) | Coupon created; coupon status changes to `won`, `lost` or `cancelled`. |
| `game_session` | `CasinoRound` post-save hook → `upsertGameSession()` | In-house rounds only. Rounds within 10 minutes of each other are folded into one session row (round count, total bet, net). Igames rounds are not included. |
| `kyc_submitted` | `server/src/services/kyc.js` | Player uploads KYC documents. |
| `risk_flag` | `server/src/services/riskEngine.js` | The risk engine opens a finding. |
| `login_risk` | `server/src/controllers/auth.js` | An account is locked after repeated failed logins. |

### Live updates

- `logActivity()` emits **`activity:new`** to the tenant admin room `t:<tenantId>:admin` (single mode before the default tenant exists: the legacy `role:admin` room); growing a game session emits **`activity:update`**. The widget does not poll.
- The admin panel joins its tenant's admin room by emitting `subscribe:admin` with its **access token**; the server checks the token's user is an admin (since 2026-10-03 — before that it trusted a client-supplied `userId`, see [09](09-bilinen-kisitlar.md#socket-rooms-trusted-the-clients-user-id--resolved-2026-10-03)).
- `server/src/jobs/closeStaleGameSessions.js` runs every 2 minutes and marks `game_session` rows that have been idle for 10 minutes as `ended`, emitting `activity:update`.
- Clicking a row expands its details. "View user" opens `/admin/users?openUser=<username>`, which opens the user's slide-over directly.
- The type filter in the widget works on the client side.
- The `summary` field is stored in Turkish for logs and direct DB inspection. The widget renders a localised text from `type` + `data` instead. A new event type must therefore put everything needed for rendering into `data`.

### Verifying it end to end

`server/scripts/verify-activity-feed.mjs` drives the feed in a browser against a **local** installation (it refuses a non-localhost `MONGODB_URI`): it approves a bank deposit and checks the row arrives over the socket without a reload, writes two in-house rounds and checks they fold into one session row, then opens a row's details and follows "View user" to the player's slide-over. Last run 2026-10-03: 8/8 PASS. On a live site, `server/scripts/verify-activity-feed-prod.mjs` runs the same three checks through the HTTP API and Socket.IO with a dedicated **test** account that is both admin and has a small balance (it creates a 10.00 deposit for that account and plays two 1.00 Dice rounds; it touches no other user). Last production run 2026-10-03: 10/10 PASS.

### Endpoints

| Method + Path | Permission | Notes |
|---|---|---|
| `GET /api/admin/activity` | `admin:activity:read` | Query: `type?`, `page` (default 1), `limit` (default 20, max 100). Returns `{ events, total, page, pages }`, newest first, `userId` populated with `username`. |
| `GET /api/admin/queues/counts` | `admin:activity:read` | Pending-work counters shared by the sidebar badges and Dashboard queue cards: `{ bank, crypto, tickets, kyc, riskFlags }`. Recomputed and pushed to the tenant admin room whenever a queue item is processed. |

---

## Dashboard pending-finance table

The Dashboard's **Pending finance** card lists the approval queue: pending crypto deposits (`CryptoDeposit.status: 'pending_approval'`), pending crypto withdrawals and bank deposit/withdrawal requests still pending from before bank transfer was removed, **longest waiting first**. Each row shows the player, the TRY amount (plus the USDT amount for crypto), the method, a risk tag and the waiting time. Risk tag: the player's risk-engine profile `HIGH`/`CRITICAL` → *High*; otherwise VIP level ≥ 2 → *VIP*; otherwise the profile level, or *Low* for KYC-approved players without a profile, else *Medium*. The *VIP* / *High* buttons filter on that tag.

Source: `GET /api/admin/queues/pending-finance?limit=` (`admin:transactions:read`, default 5, max 50) → `{ items: [{ ref, kind, userId, username, amount, usdtAmount, risk, status, createdAt }] }`, `server/src/services/pendingFinance.js`. Until 2026-10-03 the card read fields the old endpoints did not return, so player and amount showed "—" and risk was always *Medium*.

## Demo data

Fills an empty installation with realistic, removable data so the Dashboard, Analytics and list pages can be demonstrated or tested. The whole feature is off by default: it needs `DEMO_DATA=true` in `server/.env` (never available while `TENANCY_MODE=multi`), otherwise every `/api/admin/demo-data/*` endpoint answers `404 DEMO_FEATURE_DISABLED` and the panel entry is hidden — see [02 — Configuration § Tenancy and demo flags](02-yapilandirma.md#tenancy-and-demo-flags). It is unrelated to the older demo seeder library `server/src/demo/seedCore.js` (`demo_admin` / `demo_*` accounts), which has no runner since 2026-10-08: the development script that called it also deleted every user and created accounts with published passwords, so it was removed.

### How it is isolated

Every generated document carries `isSeed: true`. The field exists on 14 models: `User`, `Transaction`, `Bet`, `Event`, `CasinoRound`, `KycDocument`, `RiskEvaluation`, `RiskFinding`, `Ticket`, `Agent`, `ReferralCommission`, `BankDepositRequest`, `CryptoDeposit`, `SlikairPayment`. "Clear" deletes only `isSeed: true` documents, so real data is never touched. Generators make no external calls: no Slikair, no TronGrid, no Igames.

### Categories

`users` · `sports` · `casino` · `kyc` · `risk` · `tickets` · `agents` · `payments` (`server/src/services/demoData/registry.js`).

- **Load** writes `count` records (clamped to 1–10,000) spread over the **last 90 days** using `insertMany`. `insertMany` skips Mongoose post-save hooks on purpose, so the backfill does **not** flood the activity feed with historic events.
- Most categories pick from the existing seed-user pool, so load `users` first.
- **Clearing `users` clears everything**: the seven dependent categories are cleared first so that no orphaned `userId` references remain, and since 2026-10-03 the seed users' `ActivityEvent` rows (live-simulation output — that model has no `isSeed` flag) are deleted too, so the Dashboard feed returns to its pre-seed state. The "Clear all" button uses this path.

### Live simulation

When enabled, a background job (`server/src/jobs/demoDataLiveSimulation.js`) runs every `tickIntervalMinutes` (1–60, default 2). On each tick it picks one category, or two with 30 % probability, weighted casino 30 · sports 25 · users 20 · kyc 8 · risk 7 · tickets 5 · payments 4 · agents 1. It then creates records through the **real** entry points: `createTransaction()`, `new Bet().save()`, `new CasinoRound().save()`, plus `logActivity()` calls shaped exactly like production. As a result, new rows appear in the activity feed in real time.

- It refuses to start without at least one seed user (`400 NO_SEED_USERS`).
- It stops itself, and persists `enabled: false`, once the seed-user pool becomes empty.
- Its state is stored in `Setting` key `demoData.live.config`, and `server.js` restarts it after a reboot if it was enabled.

### Endpoints

All require `admin:demo-data:manage` **and `DEMO_DATA=true`**. The flag is checked first: with it off — the default, and always in a `TENANCY_MODE=multi` installation — every `/demo-data/*` endpoint answers `404 DEMO_FEATURE_DISABLED` to everyone, before any permission check, and the Demo data entry is hidden from the admin menu. `GET /api/admin/demo-flags` reports the effective `data` flag. Source: `server/src/config/tenancy.js`.

| Method + Path | Body | Returns |
|---|---|---|
| `GET /api/admin/demo-data/status` | — | `{ categories: { <id>: { count, … } }, live: { enabled, tickIntervalMinutes } }` |
| `POST /api/admin/demo-data/:category/load` | `{ count }` | Generator result; `400 INVALID_CATEGORY` for an unknown id |
| `POST /api/admin/demo-data/:category/clear` | — | Generator result |
| `POST /api/admin/demo-data/live/start` | `{ tickIntervalMinutes? }` | `{ enabled: true, tickIntervalMinutes }` |
| `POST /api/admin/demo-data/live/stop` | — | `{ enabled: false }` |

### Verifying it end to end

`server/scripts/verify-demo-data-checklist.mjs` runs the plan's browser checklist with Playwright against a **local** installation (it refuses any non-localhost `MONGODB_URI`, because it loads and clears data): empty start → load 50 per category → Users/Wallet/Compliance/Tickets/Agents filled → Dashboard 90-day chart and Analytics KPIs move → live simulation pushes seed-only events into the feed → "Clear all" restores every collection count, leaves a real user untouched and leaves no orphaned feed rows. Usage and prerequisites are in the file header. Last run 2026-10-03: 18/18 PASS.

### Before you go live — read this

- **Seed data is counted in Dashboard, Analytics and the queue counters.** The `isSeed` exclusion filter was removed on purpose on 2026-09-23. Clear all demo data (`users` → Clear) before reporting real numbers.
- **Seed users cannot sign in** (since 2026-10-03). Login, `/auth/refresh` and every authenticated request reject `isSeed` accounts, and each load writes a random password hash that is never stored anywhere. Before that fix the users shared a password published in the source and some could log in — see [09 — Known Limitations](09-bilinen-kisitlar.md#demo-data-seed-users--resolved-2026-10-03). Migration `0003_rotate_seed_passwords` replaces the passwords of seed users created by older versions.

---

## Casino rewards — Bonus Call and Freeround

A tab under **Casino Management** where an admin can give Igames players two provider-side rewards, cancel them and see their full history. Every grant is recorded in `CasinoPromoGrant` (`server/src/models/CasinoPromoGrant.js`).

- **Bonus Call**: triggers a win of a chosen amount (`set_point`) in a session that is **currently open**. Only sessions from the provider's `online-games` list (connected within the last 30 minutes) can be selected, and only where the provider reports `call_enable`.
- **Freeround**: gives any player a number of free rounds in one game, at a fixed bet per round, until an expiry date.

The provider's own API definition is kept with the Casino Content add-on. Integration details are in the add-on's own documentation.

### Using the tab

- **Top strip:** the agent balance and currency, plus the provider's minimum bonus-call amount (`callMin`). The form warns if the agent balance may not cover the amount entered.
- **Bonus Call form:** pick an open session (sessions that cannot take a call are dimmed), enter an amount (at least `callMin`) and an optional memo.
- **Freeround form:** search for a player and a game, then set the number of rounds (default 10), the bet per round and the expiry (default now + 7 days). The "Advanced" section holds the provider's `win` field (leave at 0) and `scenario`.
- **Two-step confirm:** the submit button turns into "Confirm" for 5 seconds; there is no browser `confirm()` dialog.
- **History table:** filter by type, status and player; it refreshes every 15 s while the tab is visible. Clicking a row opens a drawer with every field, the error and the raw provider response.
- **Shortcut from a player:** the player slide-over has a "Give casino reward" button that opens `/admin/igames?tab=bonus&user=<username>`. That player is preselected in the Freeround form, their sessions are highlighted at the top of the Bonus Call list, and the history is filtered to them.

### Statuses

- Bonus Call: `pending → running → completed | cancelled | failed`
- Freeround: `pending → active → expired | cancelled | failed`

`expired` is never stored. It is computed when reading (`effectiveStatus`: `active` + `expiresAt ≤ now`). Running bonus calls are moved to `completed` from the provider's `online-games` data each time the online-plays list is fetched, and accumulated wins (`winTotal`) are added from the BonusCall (type 32) callback.

### Server-side limits

Defined in `server/src/services/casinoPromo/limits.js`:

| Limit | Value |
|---|---|
| Bonus call `set_point` | ≥ provider `call_min`, ≤ 100,000 |
| Freeround `rounds` | 1–500 |
| Freeround `bet × rounds` | ≤ 100,000 |
| Freeround expiry | in the future, ≤ 90 days |

### Endpoints

All are under `/api/admin`. Write endpoints also apply `blockDemoAdmin` and are audited as `CASINO_PROMO_GRANT` / `CASINO_PROMO_CANCEL`.

| Method + Path | Permission | Body / query |
|---|---|---|
| `GET /igames/online-plays` | `admin:casino:read` | Also syncs running bonus calls |
| `GET /igames/promo/config` | `admin:casino:read` | → `{ callMin, agentBalance, agentCurrency }` (a field is `null` if its provider call failed) |
| `GET /igames/promo/grants` | `admin:casino:read` | `kind?` (`bonusCall`/`freeRound`), `status?`, `username?`, `from?`, `to?`, `page?`, `limit?` (≤100) → `{ items, total, page, pages }` |
| `POST /igames/bonus/start` | `admin:casino:bonus` | `{ gplay_id, set_point, memo? }` |
| `POST /igames/bonus/cancel` | `admin:casino:bonus` | `{ grant_id }`. **Changed 2026-10-02:** the provider `call_id` is no longer accepted. |
| `POST /igames/freeround/create` | `admin:casino:bonus` | `{ user_id, provider_id, game_code, game_name?, rounds, bet, win (default 0), scenario?, expires_at (ISO), memo? }` |
| `POST /igames/freeround/cancel` | `admin:casino:bonus` | `{ grant_id }` |

### Error codes

Errors use the standard envelope `{ error: { code, message } }`. The client maps `code` to `admin.casinoPromo.errors.*`.

| Code | HTTP | Meaning |
|---|---|---|
| `PROMO_PERMISSION_DISABLED` | 403 | The provider has not enabled this feature for the agent account (provider code 1010). Ask the provider to enable it. |
| `PROMO_AGENT_BALANCE_LOW` | 402 | Agent balance too low (2005) |
| `PROMO_CALL_DUPLICATE` | 409 | A pending/running call already exists for this session, or the provider says so (2011). The provider is not called a second time. |
| `PROMO_CALL_ENDED` | 409 | The call already ended (2012). When cancelling, the grant is marked `completed` instead. |
| `PROMO_USER_NOT_FOUND` / `PROMO_GAME_NOT_FOUND` | 404 | |
| `PROMO_INVALID_PARAMS` | 400 | |
| `PROMO_BELOW_MIN` / `PROMO_ABOVE_MAX` / `PROMO_INVALID_EXPIRY` | 400 | Local limit checks; the provider is not called |
| `PLAY_NOT_ACTIVE` / `CALL_NOT_AVAILABLE` | 404 / 409 | The session is no longer online, or cannot take a call |
| `PROMO_NOT_CANCELLABLE` | 409 | The freeround has no provider `frId` (see below) |
| `PROMO_GRANT_NOT_FOUND` | 404 | |
| `PROMO_PROVIDER_BUSY` | 503 | Provider maintenance or busy (1, 1018) |
| `PROMO_PROVIDER_ERROR` | 502 | Any other provider failure |

A provider answer of HTTP 200 with `code ≠ 0` is treated as a failure: the grant is saved as `failed` with the raw response.

### Provider assumptions still to confirm

The provider has not documented these points. Each one is kept in a single constant or helper so it can be corrected in one place. After the first live grant, check the grant's `providerResponse`.

1. Freeround `expirationDate` is assumed to be Unix **seconds** (`FREEROUND_EXPIRATION_UNIT`).
2. The provider's `win` field has no documented meaning. Leave it at 0.
3. `freeround/create` may not return an id. Without `frId` the grant **cannot be cancelled** from the panel (`PROMO_NOT_CANCELLABLE`).
4. Freeround winnings arrive as ordinary Win callbacks, so a freeround's `winTotal` stays `null` ("—" in the table). Bonus-call wins are matched by `call_id`.

### Tenant-scoped live notifications

Since İP-7 every admin-side notification is published through `server/src/socket/publish.js` into the emitting tenant's admin room, `t:<tenantId>:admin`: the activity feed (`activity:new`, `activity:update`), ticket events (`ticket:*`), KYC events (`kyc:*`) and the sidebar queue counts (`admin:counts`). Each tenant's staff therefore sees only its own activity, tickets, KYC submissions and queue counters; one operator's events never reach another operator's panel.

Membership is tenant-bound. `subscribe:admin` binds the socket to the tenant of the handshake `Host` and admits a token only if it was issued for that same tenant (a tenant-scoped staff token whose `sid` is that tenant, or a legacy admin user in that tenant), the admin IP allowlist allows the address and the `admin:activity:read` permission holds **in tenant scope**. A valid admin token for one tenant cannot join another tenant's admin room, anonymous and player tokens are refused, and the bot/fake-winner simulation never runs in `multi` mode, so a simulated event cannot appear either.

Live game rooms (`t:<tenantId>:live:<gameId>`) and chat rooms (`t:<tenantId>:chat:<roomId>`) carry the tenant prefix too. Campaigns follow the same rule on the delivery side: e-mail and SMS audiences (`resolveAudience`, `resolveRecipients`) always filter by the sending tenant, so a segment of another tenant resolves to zero recipients and a campaign never crosses operators.

---

## Tournaments

**Engagement → Tournaments** (`/admin/tournaments`) runs casino and sports tournaments whose prize pool grows with every entry. Players see them at `/tournaments`.

### Pool and scoring
- Pool = guaranteed amount + entries × (entry fee × contribution % + boost per entry), capped by the pool cap when it is set. A free tournament grows through the boost.
- Scoring: `wager` (amount staked), `wins` (amount won), `odds` (sports only: odds of each winning bet × 100). Only play after the player joined, inside the window, in the tournament currency and above the minimum bet/odds counts. Seed users never score. Casino play includes the settled rounds product modules report (see Noncustodial operators below).
- Prize table: percentages per place (default 30, 20, 12, 8, 6, then 4.8 × 5). Ties share the prizes of the places they cover; unused places are redistributed; the rounding remainder goes to first place.

### Lifecycle and money
- draft → published → finished → settled, or cancelled. Once published or joined, only title, description, image, end time and capacity can change.
- Money moves only at three points, each in one Mongo transaction with an idempotency key: a paid join (`tournament_entry`), **Pay prizes** (`tournament_prize`, one per winner), **Cancel and refund** (`tournament_refund`). At the end time the job marks winners `pending`; nothing is paid until an admin presses **Pay prizes**.
- Joins respect responsible-gaming limits and the player's balance.
- **Noncustodial operators** (a product module sets the tenant's mode to `noncustodial`): prizes and refunds are handed to the module's `rewardPayout` hook instead of the platform balance, with the same idempotency key ([Reward payouts](13-product-module-api.md#reward-payouts)); **Pay prizes** answers `payouts: { delivered, failed }`, and a failed delivery is retried every minute and listed at `GET /api/admin/reward-payouts` (Engagement → Reward payouts). Paid entries are refused there (`409 PAID_ENTRY_UNAVAILABLE`): tournaments are free-roll by design. The tournament editor hides the entry-fee and pool-contribution fields for such a tenant and explains why; `GET /api/admin/tournaments` returns `rewards: { noncustodial, unavailable: [{ id, title, reason }] }`, and the page lists the tenant's draft, published or finished tournaments that still charge an entry fee with a warning (nothing is changed; editing one keeps its fee). The promotion editor does the same for deposit-match promotions (`GET /api/admin/promotions` → `rewards`, reason `DEPOSIT_MATCH_UNAVAILABLE`). Casino tournaments also score the module's settled rounds, which the module reports to CORE once per round ([Module casino rounds](13-product-module-api.md#module-casino-rounds)): same window, join time and minimum bet; a module currency counts when it is the tournament currency or is mapped to it in the platform module currency table.

### Demo mode
With `DEMO_DATA=true`, the page shows a demo panel. Demo tournaments take seed users as players (**Add demo players**), simulate their play every minute and, at the end time, assign winners and losers automatically without writing any ledger row. Real players join demo tournaments for free. **Demo autopilot** keeps one running and two upcoming demo tournaments. Load demo users first (Demo Data → Users).

### Endpoints
Player: `GET /api/tournaments?phase=running|upcoming|finished`, `GET /api/tournaments/:id`, `GET /api/tournaments/:id/me`, `POST /api/tournaments/:id/join`.
Admin (`admin:settings:*`): `GET|POST /api/admin/tournaments`, `GET|PATCH|DELETE /api/admin/tournaments/:id`, `POST /api/admin/tournaments/:id/{publish,end,refresh,settle,cancel,demo-players}`, `POST /api/admin/tournaments/demo/autopilot`.

## Reward payouts

Engagement → **Reward payouts** (`/admin/reward-payouts`, shown in the menu only when the tenant's product mode is
`noncustodial`) lists the rewards CORE handed to the product module's `rewardPayout` hook: tournament prizes and
refunds and promotion bonuses ([Reward payouts](13-product-module-api.md#reward-payouts)). A status filter (all,
failed, pending, delivering, paid) with a count per status, the last error and the next automatic attempt of a
failed payout, and a **Retry now** action for pending and failed payouts (`POST /api/admin/reward-payouts/:id/retry`).
Reading needs `admin:transactions:read`, retrying `admin:transactions:write`.

## Wallet screening settings

Compliance → **Wallet screening** (`/admin/compliance?tab=screening`) shows the operator's screening provider, the
screening mode (off, report only, enforce) and a misconfiguration, if any; and for TRON (TRC20) addresses whether
the provider can screen them (with the reason when it cannot), the effective rule (monitor or enforce) with its
source and the API's warning. The operator's own TRON rule is chosen there: **Monitor** (unscreened TRON addresses
are logged and let through) or **Enforce** (refused like a provider outage), saved to the operator policy
(`PUT /api/admin/compliance/policy`, the other rules kept). **Enforce** is selectable only when the provider can
screen TRON; a refusal by the API is shown with its message. Reading needs `admin:settings:read`, saving
`admin:settings:write`. Confirm TRON coverage with the screening vendor before go-live
([TRON (TRC20)](14-compliance-policy.md#tron-trc20)).

## Wallet screening holds

Wallet → **Screening holds** (`/admin/wallet?tab=screening`) lists the crypto deposits whose source wallet was
screened out (`screening_held`, [Wallet screening](14-compliance-policy.md#wallet-screening)), with the released
and returned ones under their own filters. **Release** (optional note) credits the deposit as a normal deposit;
**Return** (reason required) records that it is refused and never credits it; sending the USDT back on chain is
the operator's own step. Both actions are idempotent, need `admin:transactions:write` and are written to the audit
log (`CRYPTO_SCREENING_HOLD_RELEASE`, `CRYPTO_SCREENING_HOLD_RETURN`).

**Noncustodial operators:** the manual balance form of the user slide-over is replaced by a notice, and the server
refuses manual balance changes and bonus forfeits there (`410 CUSTODIAL_DISABLED`): the player's money is on chain.

## Emergency staff recovery — `scripts/staff-recover.mjs`

A command-line tool for the host terminal, for when no one can get into the staff panel: the owner's password is lost, an account is locked behind 2FA, or the first owner was never created. It talks **directly to the server database** and does not need the API to be running. Staff identities live in the `StaffAccount` collection since İP-3; the legacy `User.role: 'admin'` login in single mode keeps working and is not touched by this tool.

**Connection.** The script needs the same `MONGODB_URI` the server uses. In CLI mode it loads the root `.env` and then `server/.env`, and it never guesses a database: without a URI it exits with an error. If the process is already connected (for example inside a test or another tool that imported the script), it reuses that connection and refuses to run when the URI names a different database. The owner grant needs the `platform_owner` and `tenant_owner` role templates and the default tenant; without them the action fails with a clear message.

```bash
node scripts/staff-recover.mjs --list
node scripts/staff-recover.mjs --email owner@example.com --reset-password 'NewStrongPass1'
node scripts/staff-recover.mjs --email owner@example.com --reset-2fa
node scripts/staff-recover.mjs --email owner@example.com --promote-owner
node scripts/staff-recover.mjs --create-owner --email owner@example.com --username owner --password 'NewStrongPass1'
```

| Option | What it does |
|---|---|
| `--list` | Prints every staff account: email, username, status, 2FA on/off and the roles with their scope |
| `--email <email> --reset-password <password>` | Sets a new password and bumps `tokenVersion`, so every token already issued to the account is rejected at once |
| `--email <email> --reset-2fa` | Disables 2FA, deletes the stored secret and the backup codes, and bumps `tokenVersion` (old sessions die) |
| `--email <email> --promote-owner` | Grants `platform_owner` and `tenant_owner` on the default tenant; existing grants are reported as already held |
| `--create-owner --email <email> --username <username> --password <password>` | Creates the staff account (or reuses an existing one with that email, leaving its password and 2FA untouched) and grants the owner roles |
| `--help`, `-h` | Prints usage |

**Idempotency.** Every action can be re-run safely: a role that is already held is reported, not duplicated; an account that already exists is reused by `--create-owner`. The exit code is `0` on success and `1` on any error; errors go to stderr. Options can be combined in one call (for example `--reset-password … --promote-owner`), and actions run in a fixed order: list, create-owner, reset-password, reset-2fa, promote-owner.

**After a reset.** Password and 2FA resets invalidate existing sessions; in multi mode the staff member still has to set up 2FA again before their next staff login completes (2FA is mandatory there). Change the temporary password from the panel once access is restored.

## Multi-Operator Administration

In multi mode, a Tenant administrator manages branding/site name, legal entity, and integration settings for their own operator. When branding/site name is absent, the client uses the Tenant name as its fallback; legal pages use the Tenant's legal-entity name, registration number, and address.

Staff tokens are separate from player tokens. In multi mode, staff cannot receive an access token until they complete 2FA setup at first login. Platform-scoped staff are read-only on operator routes; temporary write access is possible only through a justified, audited Platform Owner grant of at most 24 hours.

The **Partner grants** section is available only to the operator's own staff. `admin:partner-grants:read` lists grants; `admin:partner-grants:write` creates or revokes a grant with a reason, scope, and expiry of at most 90 days. Partner staff cannot manage grants for their own access. Every grant, revocation, and access through a grant is audited.
