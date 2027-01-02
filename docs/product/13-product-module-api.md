# Product module extension API

CORE can run with no product add-on installed. Product modules are separately versioned packages installed
alongside CORE; their implementation, configuration, models and dictionaries belong to their own repository.
The existing premium integrations continue to use their legacy loaders. A new product module uses the
manifest API below, without adding imports of its internal files to CORE.

## Installation and discovery

Install the server entry point at `server/src/premium/<name>/module.js`, with a default-exported manifest.
CORE discovers manifests once during application boot, in directory-name order. A missing premium directory
or a directory without `module.js` is ignored. Duplicate keys, invalid contracts and import failures in an
installed manifest fail boot instead of silently changing product mode. Imports should define hooks without
starting jobs or opening network connections. Discovery runs after CORE services have evaluated, so manifests
can consume the public CORE APIs, including `server/src/tenancy/index.js`.

Install the optional client entry point at `client/src/premium/<name>/module.js` (or `module.jsx`). Vite's
manifest glob includes only installed modules, in sorted path order. Rebuild the client after installation
or removal. There are no NC imports, SDK dependencies or NC environment requirements in a CORE-only build.
Use the scripts below rather than placing the files by hand.

## Installing, verifying and removing a module

Modules are mounted with three scripts in the CORE root. They are generic: a module describes itself in its
own `package.json`, and CORE contains no module-specific names.

```sh
npm ci --prefix server && npm ci --prefix client          # CORE dependencies first
node scripts/install-module.mjs <name> <git-url|directory> --ref <tag>
node scripts/verify-module.mjs <name>
npm run build --prefix client                             # then restart the server
```

`install-module.mjs` places the module at `server/src/premium/<name>` (a `git clone`; `--submodule` uses
`git submodule add` instead, for installations that track their modules in their own repository; a source
directory that is not a git repository is copied without `node_modules`). `--ref` checks out a tag, branch
or commit; production installations always pin a release tag. The script then creates the relative symlink
`client/src/premium/<name>` → the module's client entry directory and runs the module's install scripts in
the module root:

| Module `package.json` | Used by the installer |
| --- | --- |
| `vip90Module.client` | Client entry directory, relative to the module root (for example `client/src/<dir>`). Without it, the single `client/src/<dir>` containing `module.js`/`module.jsx` is used; a module without one is server-only and gets no link. |
| `scripts["module:install"]` | Installs the module's server dependencies. Without it the installer runs `npm ci` (with a lockfile) or `npm install`. |
| `scripts["client:install"]` | Runs after `module:install` when the module has a client entry; it may link host client packages, so the host client dependencies must be installed first. |

The scripts receive `VIP90_HOST_ROOT` (the CORE root). `--skip-deps` mounts the files only;
`node scripts/install-module.mjs <name> --deps` (re)runs the install scripts later, for example after the
module or its dependencies changed. The installed commit is printed. In a git checkout of CORE, a cloned
module and its client link are added to `.git/info/exclude`, so a separately licensed module is never
committed into the CORE repository by accident. The installer refuses an existing destination and rolls
back a source that has no `module.js`.

`verify-module.mjs [<name>…]` (all installed modules when no name is given) checks that `module.js` has a
default export accepted by CORE's manifest contract and that its `key` equals the install name; that the
client link exists, resolves to the declared client entry and contains a default-exported `module.js`/
`module.jsx`; that every installed `routes.json` follows the build's rules; and that no CORE file outside
`server/src/premium/` and `client/src/premium/` imports a module path. `--no-import` checks the server
manifest statically, without evaluating module code. The exit code is 1 on any error.

`node scripts/remove-module.mjs <name>` reverses the installation: it removes the client link and the
module directory (deinitialising and removing a submodule; commit the `.gitmodules` change), and refuses a
module checkout with uncommitted changes unless `--force` is given. Rebuild the client and restart the
server afterwards. Tenant entitlements naming a removed module are left in place and no longer change
product mode; remove them as well when the module is retired. The module's own database collections are
not touched.

### Central (multi-operator) installation

A module is installed **once** per CORE installation, whatever the tenancy mode; there is no per-tenant
code. With `TENANCY_MODE=multi` (see [12 — Multi-Operator Installation](12-cok-operator.md)), a tenant uses
a module only when its key is in the tenant's `entitlements.modules`; every other tenant keeps CORE's
behaviour. Grant the entitlement when provisioning the operator (`entitlements.modules` in the platform or
partner provisioning request; a partner can only grant modules in its permitted modules). CORE has no API
yet for changing the entitlements of an existing tenant; until it has, an operator with database access
changes them directly, for example with `mongosh`:

```js
db.tenants.updateOne({ key: '<tenant key>' }, { $addToSet: { 'entitlements.modules': '<name>' } })
db.tenants.updateOne({ key: '<tenant key>' }, { $pull: { 'entitlements.modules': '<name>' } })   // revoke
```

In single mode the default tenant (`isDefault: true`, key `default`) is the only tenant and is entitled in
the same way. Entitlements are read per request, so a grant or revocation needs no restart, but a module
that changes product mode can make existing custodial features unavailable to that tenant: follow the
module's own migration notes before granting it to a tenant that already has data. Rebuild the client
after every installation or removal; one client build serves every tenant, and modules select their
behaviour per tenant from `GET /api/modules`.

## Server manifest

The manifest has one required field, `key: string` (lowercase letters, digits and hyphens). Other fields
are optional:

| Hook | Signature / value | Contract |
| --- | --- | --- |
| `productMode` | `(tenant) => { mode, disabledApiPrefixes } \| null`, optionally async | Called only when this module key occurs in `tenant.entitlements.modules`. The first non-null provider wins; `null` delegates to the next provider. `mode` is `custodial` or `noncustodial`; prefixes are absolute `/api/…` paths. |
| `rawBodyRoutes` | `[{ path, router }]` | Express routers mounted after tenant resolution, the API rate limiter, admin IP allowlist and custodial gate, **before every CORE body parser**. The module supplies its own raw parser, size limit, authentication and HMAC verification. |
| `platformRoutes` | `[{ path, router, bodyLimit? }]` | Multi-mode platform-only routers at `/api/platform/modules/<key><path>`, where `path` starts with `/`. CORE applies the platform host guard, platform staff authentication and `platform:tenants:manage` permission; tenant entitlement is not checked. Routers may add stricter checks. Unavailable in single mode. Optional `bodyLimit` raises the JSON body limit of that route; see [Platform route body limit](#platform-route-body-limit). |
| `routes` | `[{ path, router }]` | Express routers mounted after CORE JSON/urlencoded parsing, sanitization and cookies, before CORE route fallbacks. `path` starts with `/api/`. The entitlement is checked on each request. Module routes must provide their own authentication/authorization. |
| `profileRoutes` | Express router / middleware | Merged at `/api/users/me`, after CORE `requireAuth`, before CORE `/me` handlers. Paths are relative to `/me`: `router.get('/profile', …)` serves `/api/users/me/profile`. An entitled module can handle a CORE `/me` path; calling `next()` retains the CORE fallback. Validation and module profile storage belong to the module. |
| `jobs` | `{ start(context), stop(handle, context) }`, optionally async | `start` returns an opaque handle. Context is `{ app, httpServer, io, role }` (`role`: `all` or `worker`). CORE starts jobs after database/tenancy boot, before listening, and awaits stops before disconnecting MongoDB on shutdown. A `ROLE=web` process never starts module jobs; with several `worker` processes every one of them calls `start`, so a module that must run a job once per deployment leases it itself (CORE's `server/src/scale/jobLease.js` is the shared lease). |
| `migrationsDir` | absolute directory path (string) | The module's data migrations. Registration fails unless it is an absolute path to an existing directory. See [Module migrations](#module-migrations). |
| `financeSources` | `[{ key, dailyStats(tenantId, range), lookbackDays? }]` | Daily finance figures the module contributes to tenant daily statistics, stored apart from CORE's custodial totals. Called only for tenants entitled to the module. See [Module finance sources](#module-finance-sources). |
| `windDownRoutes` | `['/api/…', …]` path prefixes | Kept served for a `suspended` or `closed` tenant entitled to the module (obligations owed to players, e.g. withdrawals and exits); everything else of that tenant stays `503 TENANT_SUSPENDED` / `404 TENANT_CLOSED`. CORE binds such a request with `req.tenant.status`; the module decides what it still serves. See [Tenant lifecycle hooks](#tenant-lifecycle-hooks). |
| `goLiveGates` | `[{ key, evaluate(tenant) }]` | Gates the module adds to the tenant go-live checklist (provisioning → active and suspended → active), reported as `<module>.<key>`. Called only for tenants entitled to the module. See [Tenant lifecycle hooks](#tenant-lifecycle-hooks). |
| `cspDirectives` | `(tenant) => { <directive>: [source, …] } \| null`, optionally async | Content-Security-Policy sources the module's browser code needs (sign-in, wallet, RPC origins). Called only for tenants entitled to the module, per page request. See [Module CSP sources](#module-csp-sources). |
| `rewardPayout` | `(payout) => { ref? } \| void`, optionally async | Takes the rewards CORE would credit to a platform balance (tournament prizes and refunds, promotion bonuses) for a tenant whose product mode is `noncustodial` and that is entitled to the module. Must be idempotent on `payout.idempotencyKey`. See [Reward payouts](#reward-payouts). |

Product providers receive a lean Tenant projection (`_id`, `key`, `entitlements`), not a process-wide
product setting. No provider, absent module, absent tenant, or no matching entitlement yields
`{ mode: 'custodial', disabledApiPrefixes: [] }`. In single mode, host resolution binds the default tenant;
its entitlement is used in exactly the same way. An installed NC module returning `noncustodial` for the
`nc` entitlement changes only that tenant. Setting an entitlement without installing its module does not
change CORE's custodial default.

Example module-owned manifest (routers and prefix list are exported by that module):

```js
export default {
  key: 'nc',
  productMode: tenant => ({ mode: 'noncustodial', disabledApiPrefixes: CUSTODIAL_PREFIXES }),
  rawBodyRoutes: [{ path: '/api/nc/provider/callback', router: callbackRouter }],
  routes: [{ path: '/api/nc', router: ncRouter }],
  profileRoutes: ncProfileRouter,
  jobs: { start: startSupervisor, stop: stopSupervisor },
  migrationsDir: fileURLToPath(new URL('./server/migrations/', import.meta.url)),
};
```

CORE owns the following runtime methods on `extensions` from `server/src/extensions/index.js`:

- `discoverExtensions(): Promise<void>` — the once-only boot discovery.
- `extensions.productMode(tenant): Promise<{ mode, disabledApiPrefixes }>` — provider chain with custodial fallback.
- `extensions.productModeInfo(req): Promise<{ productMode, disabledApiPrefixes }>` — public response shape.
- `extensions.custodialGate(req, res, next)` — answers `410` with `error.code: 'CUSTODIAL_DISABLED'` for a disabled API prefix or its descendants. Matching follows Express's default case-insensitive path semantics and uses segment boundaries.
- `extensions.assertCustodialMoney(tenantId?): Promise<void>` — throws the same status/code for a noncustodial tenant. Without an explicit id it uses the current tenant context, or the default tenant in single mode. `sendTip` and `createRain` call it before balance work, covering both HTTP and Socket.IO. `chat:error` includes the code on refusal.
- `extensions.mount(appOrRouter, 'rawBodyRoutes' | 'routes' | 'profileRoutes' | 'platformRoutes'): void` — installs dispatchers; `platformRoutes` must only be mounted behind the CORE platform guard.
- `extensions.startJobs(context): Promise<void>` / `extensions.stopJobs(): Promise<void>` — lifecycle calls.
- `extensions.migrationDirs(): { key, migrationsDir }[]` — installed modules that ship migrations.
- `extensions.platformBodyLimits(): { path, limit }[]` — JSON body limits declared on platform routes (see [Platform route body limit](#platform-route-body-limit)).
- `extensions.financeSources(tenantOrId): Promise<{ module, key, source, lookbackDays, dailyStats }[]>` — finance sources of the installed modules the tenant is entitled to; no tenant lookup when none is installed.
- `extensions.windDownRoute(path, tenant): boolean` — whether a path stays served for a suspended or closed tenant (a `windDownRoutes` prefix of a module the tenant is entitled to).
- `extensions.goLiveGates(tenant): { module, key, gate, evaluate }[]` — go-live gates of the modules the tenant is entitled to.
- `extensions.cspDirectives(req): Promise<{ <directive>: string[] }>` — CSP sources of the modules the request's tenant is entitled to, merged without duplicates; empty (and no tenant lookup) when no installed module declares the hook.
- `recordModuleCasinoRound(round)` (`server/src/services/tournaments/moduleRounds.js`, not on `extensions`) — reports one settled round of the module so CORE tournaments score it; see [Module casino rounds](#module-casino-rounds).
- `extensions.rewardPayoutRoute(tenantId?): Promise<{ mode: 'custodial' } | { mode: 'noncustodial', tenantId, module, rewardPayout }>` — where a reward credit of the tenant goes (default: the current tenant); `module`/`rewardPayout` are `null` for a noncustodial tenant without the hook. No tenant lookup when no installed module declares `productMode`.

`GET /api/modules` retains its `modules` list and additionally publishes `productMode` and
`disabledApiPrefixes`. Mode is still returned if the legacy module listing fails. Responses use `no-store`.
The HTTP gate and metadata use the same provider chain. Tenant lookups are local to a request, refreshed
if staff authentication binds another tenant, and are skipped entirely when no extension is installed.
Provider/lookup errors are forwarded to the normal error handler; they do not silently enable money operations.
Existing staff, IP, cross-tenant and platform write-grant checks remain in force.

Jobs start once per installed manifest and stop once in reverse order; failed startup unwinds previously
started jobs, and a stop failure does not prevent other module stops. A failing `start` must clean up any
resources it allocated before throwing. This is a process lifecycle hook: deployment selection, per-tenant
job activation, leases and the tenant stack supervisor are later work (WP3/WP5), owned by the add-on.

### Shutdown hooks and lease namespaces

A module that keeps a lease of its own outside the `jobs` hook (the in-house round loops run in web processes,
which start no module jobs) uses two CORE helpers; CORE never imports the module:

- `registerShutdownHook(name, fn)` (`server/src/scale/shutdownHooks.js`) returns an unregister function. CORE's
  graceful shutdown (SIGTERM, SIGINT, a lost platform lease) runs every registered hook once, all at the same
  time, before it stops module jobs and closes the shared store and MongoDB. The run is bounded by
  `SHUTDOWN_HOOK_TIMEOUT_MS` (default 5 s): a hook that hangs or throws is logged and shutdown goes on. The
  typical hook releases the module's lease, so another process takes the work over at once instead of after
  the lease TTL.
- `registerLeaseNamespace(prefix)` (`server/src/scale/jobLease.js`) adds a key prefix such as
  `inhouse:rounds:` to the orphan monitor of the platform lease collection (`jobleases`): a lease of that
  namespace with no holder for 2 minutes raises the same CRITICAL `job_lease_orphaned` alert as a platform one.
  Register only a namespace the deployment really runs (an unregistered stale row raises nothing).

## Platform route body limit

CORE parses JSON bodies with a global `10kb` limit. A platform route that needs larger bodies (for example
an import with evidence) declares `bodyLimit` on its `platformRoutes` entry:

```js
platformRoutes: [{ path: '/deployments', router: deploymentsRouter, bodyLimit: '256kb' }],
```

- **Value.** A positive integer of bytes, or a string with the unit `b`, `kb` or `mb` (`1kb` = 1024 bytes),
  at most `1mb` (1,048,576 bytes). Anything else (zero, a fraction, an unknown unit, over the cap) fails
  registration with `Invalid platformRoutes`, so a broken manifest fails boot.
- **Scope.** In multi mode CORE mounts a JSON parser with that limit at `/api/platform/modules/<key><path>`
  (and below it), before its global parser, and runs it only when the request reaches the platform host
  (`PLATFORM_HOST`). Every other path, the same path on a tenant host, the module's other platform routes
  and URL-encoded bodies keep the global `10kb` limit. A body over the declared limit answers `413`.
- **Order.** The parser runs before the platform router, so a body up to the declared limit is read before
  platform staff authentication rejects an unauthenticated request (the same order as CORE's own larger
  limits for branding and pages). Keep the limit as small as the route needs.

## Module migrations

A module that declares `migrationsDir` ships migrations in the same format as CORE's
`server/migrations/`: one ES module per file with a default export `{ version, up, name?, description? }`;
files starting with `_` (shared helpers) and non-`.js` files are ignored, and a file that breaks the
contract is an error, never skipped.

- **Discovery.** `discoverMigrations()` (`server/migrations/index.js`) reads CORE's directory, then runs the
  same one-time extension discovery as app boot (`discoverExtensions()`), so `node server/scripts/migrate.js`,
  the health check and the upgrade handler see the installed modules without loading the app. A caller
  that passes its own directory gets that directory alone.
- **Names.** A module migration is recorded as `<moduleKey>:<file name without .js>` (for example
  `nc:0001_nc_tenant_backfill`) in the same `Migration` collection, so it can never collide with a CORE
  name. The file's own `name` field is not used for modules.
- **Order.** All CORE migrations first (semver, then name, as before), then each module in key order, its
  migrations by file name. A module's `version` is its own release line: it does not reorder it against
  CORE and is not compared with a CORE `targetVersion` (`migrate.js --to`, the update handler), which
  bounds CORE migrations only.
- **Semantics.** Unchanged: a migration is recorded only after `up()` succeeds, recorded ones are skipped,
  and `up()` returning `{ deferred: true }` leaves it unrecorded for a later run. Module migrations run
  without a tenant context; they should use native collections (or document why a CORE platform context
  is needed) and be idempotent.
- Without installed modules that declare `migrationsDir`, discovery and ordering are exactly CORE's.

## Module finance sources

A module whose play or fees never pass through CORE's custodial ledger (`Transaction`, `CasinoRound`,
`Bet`) reports its daily figures through `financeSources`. Each entry:

| Field | Contract |
| --- | --- |
| `key` | Lowercase letters, digits and hyphens, unique within the module. Rows are stored under `source = '<moduleKey>:<key>'`. |
| `lookbackDays` | Optional integer `0`–`31` (default `0`). Aggregating day `D` asks the source for `[D − lookbackDays, D]`, so figures that change after their day (a late void) are corrected. |
| `dailyStats(tenantId, range)` | Optionally async. `tenantId` is the hex id; `range` is `{ from, to, start, end, excludedUserIds }`: `from`/`to` are inclusive UTC `YYYY-MM-DD` days, `start`/`end` the half-open `Date` interval `[from 00:00, to + 1 day 00:00)`, `excludedUserIds` the tenant's bot and seed user ids as strings. Runs in the tenant's context (`runWithTenant`). Resolves to an array of rows. |

A row is `{ date, currency, …columns }`, one per day and currency, with `date` inside the range. Columns
reuse `TenantDailyStat`'s names and units (major units of `currency`, as `Number`); every column is
optional and defaults to `0`:

| Column | Meaning |
| --- | --- |
| `casinoTurnover`, `casinoGgr` | Casino-style stakes and house result (`casinoGgr` may be negative). |
| `sportsTurnover`, `sportsGgrRealized` | Sports stakes and realized house result (may be negative). |
| `bonusCost`, `providerFees` | Costs, as in `TenantDailyStat`. `bonusCost` is the module's own reward cost (never a CORE `RewardPayout`) and may be negative (forfeits above grants). |
| `feeRevenue`, `feeRevenueCount` | Operator income outside GGR (for example relay or service fees) and its event count. Never part of GGR. |
| `rounds`, `activePlayers` | Settled rounds and distinct players (integers). |

Unknown fields, a day outside the range, a duplicate `(date, currency)`, a non-finite number, a negative
value in a column other than the GGR columns and `bonusCost`, or a non-integer count refuse the source's whole result.

**Aggregation and storage.** `aggregateTenantDailyStat(tenantId, day)` first recomputes the custodial
`TenantDailyStat` row exactly as before, then calls `aggregateModuleDailyStats(tenantId, day)`
(`server/src/services/tenantDailyStat.js`; pass `{ moduleSources: false }` to skip it). That function
asks each entitled source for its range and writes the rows to the platform collection
`TenantModuleDailyStat`, unique on `(tenantId, source, date, currency)`, with `product` set to the module
key. The source's rows for the range **replace** what was stored for that source: returned rows are
upserted and rows it no longer reports are deleted, so a re-run is idempotent and a source can never add its
figures twice. A source that throws or returns an invalid result leaves its stored rows untouched; the other
sources still run and the call then rejects with an `AggregateError` whose errors carry `source`. The
custodial row has already been written at that point.

**Consumers.** NGR, revenue share, partner statements, platform reports and partner metrics read their
daily rows through one shared merge, `loadFinanceDailyRows` (`server/src/services/financeDailyRows.js`),
which adds a module's GGR, turnover, bonus and provider-fee columns to the custodial columns of the same
tenant, day and reporting currency and carries `feeRevenue` / `feeRevenueCount` as operator income outside
GGR and NGR. A module currency that is not a CORE currency is converted only through the platform table
`finance.moduleCurrency.<symbol>`; rows in an unmapped currency are excluded and reported as warnings. A
tenant without module rows reads exactly its `TenantDailyStat` documents. Details:
[Multi-operator installation](12-cok-operator.md#product-module-figures-in-ngr-revenue-share-and-billing).
`getTenantModuleDailyStats({ tenantId, from, to, source? })` still returns the stored rows as reported.
The server runs `aggregateTenantDailyStat` for every active or suspended tenant daily at 00:30 UTC for
yesterday and today, so each source is asked for `[yesterday − lookbackDays, today]` every day.

The module guarantees that what it reports is not also in CORE's custodial ledger; CORE keeps the two
apart by storage.

## Module CSP sources

In production CORE sends a Content-Security-Policy built from its base list and the analytics hosts of the
SEO settings (`server/src/seo/http.js`, [SEO settings](../seo-settings.md)). A module whose browser code calls
other origins (an identity provider, a wallet relay, a bundler, the chain RPC) declares them with
`cspDirectives(tenant)`:

```js
cspDirectives: async (tenant) => ({
  connectSrc: ['https://auth.example.com', await rpcOriginOf(tenant)],
  imgSrc: ['blob:'],
}),
```

- **Directives.** `connectSrc`, `imgSrc`, `scriptSrc`, `styleSrc`, `fontSrc`, `frameSrc`, `mediaSrc`,
  `workerSrc` (helmet's names). Sources are added to CORE's list for that directive; a directive the base
  policy does not set (`workerSrc`, `mediaSrc`) starts from the directive the browser would otherwise fall
  back to. The restricting directives (`default-src`, `frame-ancestors`, `object-src`, `base-uri`,
  `form-action`) cannot be changed.
- **Sources.** A scheme (`blob:`, `wss:`) or an origin (`https://host`, `https://*.host`, an optional port).
  Paths, queries, credentials, quoted keywords (`'unsafe-eval'`, nonces, hashes) and a bare `*` are refused,
  so a credentialed URL (an RPC endpoint with its key in the path) never reaches the public header: pass
  `new URL(url).origin`. A module answer that breaks these rules fails the request (`500`) instead of
  widening the policy.
- **Tenant.** CORE asks the hook after tenant host resolution, only for a tenant entitled to the module,
  with the lean tenant. The answer may differ per tenant (each tenant's own RPC origin). `null` adds nothing.
- **Scope.** Page (non-`/api`) responses in production. Without a contribution the policy is exactly CORE's;
  development sends no CSP. Responses CORE refuses before the tenant is known keep the base policy.
- **Opener policy.** A page that carries module sources is served with
  `Cross-Origin-Opener-Policy: same-origin-allow-popups` (`MODULE_PAGE_OPENER_POLICY`): wallet SDKs a module
  loads through those sources (Coinbase Wallet / Base Account popups, for example) report back to their opener
  and stop working under helmet's `same-origin`. Every other response (other tenants, the platform host,
  `/api`, pages whose policy only SEO analytics hosts extend, development) keeps `same-origin`.

## Reward payouts

CORE credits rewards to the platform balance: tournament prizes (`tournament_prize`), entry-fee refunds of a
cancelled tournament (`tournament_refund`) and promotion bonuses (`bonus`, with a CORE wagering lock). A player
of a `noncustodial` tenant has no platform-held balance, so every one of these credits goes through one CORE
function, `creditReward` (`server/src/services/rewardPayout.js`):

- **Custodial tenant** (no noncustodial product mode): unchanged. The balance is credited and the same ledger
  row, with the same idempotency key, is written in the caller's Mongo transaction.
- **Noncustodial tenant, module declares `rewardPayout`:** the balance is never touched and no ledger row or
  CORE wagering lock is written. A `RewardPayout` row (tenant-scoped) is written in the caller's transaction
  (prize claimed, promotion claimed) and delivered to the hook after the commit.
- **Noncustodial tenant without the hook:** the credit is refused with `409 REWARD_PAYOUT_UNAVAILABLE`; the
  caller's transaction rolls back (a prize stays `pending`, a promotion stays unclaimed).

The hook receives one plain object per payout:

| Field | Meaning |
| --- | --- |
| `idempotencyKey` | Stable per payout: the key the custodial ledger row uses (`tournament_prize_<tournament>_<user>`, `tournament_refund_<tournament>_<user>`, `promo_claim_<promotion>_<user>`). Unique per tenant; the same value on every retry. |
| `payoutId`, `tenantId`, `userId` | Hex ids (strings). |
| `kind` | `tournament_prize`, `tournament_refund` or `promotion_bonus`. |
| `amount`, `currency` | Major units of the tenant's CORE currency (the tournament currency; the active currency for a promotion). The module converts to its own unit and refuses a currency it cannot map. |
| `reason`, `source` | Display text and what earned it: `{ type: 'tournament' \| 'promotion', id }`. |
| `wagering` | `null`, or for a promotion bonus `{ multiplier, required, deadline, gameWeights }`: the module must hold the bonus until the player wagered `required` (in `currency`) on its own play, and may drop it after `deadline` (`null`: the module's default lifetime). |
| `metadata`, `createdAt` | Extra source details (`{ rank, score }` for a prize). |

The hook resolves (optionally with `{ ref }`, the module's own reference, stored as `moduleRef`) once it has
durably recorded the payout, or throws. **Delivery contract:**

- A payout is claimed (`pending`/`failed` → `delivering`, 2-minute lease) before the hook is called, then
  marked `paid` or `failed` (`lastError: { code, message }`, `attempts`, `nextAttemptAt`: back-off 1 minute,
  doubling, at most 1 hour). A hook that refuses throws an error with a `code`; refusing and throwing are the
  same to CORE: visible, retried, never lost.
- The reward-payout job (every minute, platform schedulers, every active, suspended and closed tenant in its own
  tenant context) delivers due `failed` rows, `pending` rows left by a crash between the commit and the
  delivery and `delivering` rows whose lease ran out. An admin can list them and retry one now:
  `GET /api/admin/reward-payouts?status=failed` (`admin:transactions:read`),
  `POST /api/admin/reward-payouts/:id/retry` (`admin:transactions:write`); the admin panel's
  Engagement → Reward payouts page (shown when the tenant's product mode is `noncustodial`) lists them with a
  status filter and a retry action for pending and failed payouts.
- CORE never writes two rows for one key, and the event that earns the reward is claimed once (a prize entry
  `pending → paid`, the promotion's `claimedBy`). A lease that expires while the hook is still working can make
  CORE call the hook twice with the same key, so **the hook must treat a repeated key as a no-op**.
- A payout is a cost in the tenant's daily figures on the day it became `paid` (see
  [Multi-operator installation](12-cok-operator.md#reward-costs-in-the-daily-figures)); the module must not
  report the same reward again through its finance source.
- **Forfeits.** A promotion bonus the module drops because its wagering was not met before the deadline is
  reported back with `recordRewardPayoutForfeit({ idempotencyKey })` (`server/src/services/rewardPayout.js`, in the
  payout's tenant context): the `paid` `promotion_bonus` payout of that key is marked once (`forfeitedAt`,
  `forfeitedAmount` = its amount) and the daily figures subtract it on the day CORE recorded it. It answers
  `{ recorded: true, amount }` the first time and `{ recorded: false }` for a repeat, an unknown key, a key of
  another tenant, an unpaid payout or a prize/refund, so a module can retry safely.
- **Game weights.** `wagering.gameWeights` is the promotion's per-game-type override of CORE's wagering weights;
  the module applies `getWeight(gameType, gameWeights)` (`server/src/services/wagering.js`) to its own settled
  stakes, the rule CORE uses for the same promotion's custodial play.

**Debits from the platform balance are refused on a noncustodial tenant** until a dedicated design exists:
joining a paid tournament answers `409 PAID_ENTRY_UNAVAILABLE` (free-roll tournaments work), and claiming a
deposit-match promotion (type `welcome`, which reads the first deposit from the platform ledger) answers
`409 DEPOSIT_MATCH_UNAVAILABLE`. Fixed-amount promotions are paid through the hook. This is the settled design
(2026-12-22): tournaments are free-roll there and deposit bonuses come from the module's own programme. The admin
lists tell the editors so (`rewards: { noncustodial, unavailable }` on `GET /api/admin/tournaments` and
`GET /api/admin/promotions`, `server/src/services/rewardRestrictions.js`).

CORE rewards that never reach a noncustodial tenant and therefore do not use the hook: VIP cashback, VIP
level-up rewards and referral commissions are triggered by custodial bets and casino rounds (a noncustodial
module pays its own VIP rewards); tips and rain are refused by `assertCustodialMoney`; an admin manual balance
adjustment (including its `bonus` type) is an operator action on the platform balance, not a reward.

## Module casino rounds

CORE tournaments score recorded play (`server/src/services/tournaments/scoring.js`): CORE's own casino rounds
(`CasinoRound`) and sports bets (`Bet`). A module whose rounds never reach `CasinoRound` (a noncustodial module
settles them off the platform balance) reports each settled round to CORE, once it is final, with
`recordModuleCasinoRound` from `server/src/services/tournaments/moduleRounds.js`:

| Field | Meaning |
| --- | --- |
| `module` | The module key (the manifest `key`). |
| `roundId` | The module's stable id of the round; the idempotency key. `(module, roundId)` is unique per tenant: a repeated report writes nothing and answers `{ recorded: false }`. |
| `userId` | The CORE user who played the round. |
| `gameId` | The module's game id or slug (informational). |
| `stake`, `win` | Major units of `currency`, both `>= 0` (`win` is the gross payout, `0` for a loss). |
| `currency` | The module's own currency code, for example its token symbol. |
| `settledAt` | When the round settled (default: now). Tournament windows and join times are compared with it. |

The call runs in the round's tenant context (a module calls it while it settles the round for that operator) and
writes a tenant-scoped `ModuleCasinoRound` row; it moves no money. A malformed round throws
`400 INVALID_MODULE_ROUND`. Call it only for settled rounds, and never fail the round because of it: it is
bookkeeping after the money already moved.

Scoring counts a module round as casino play of the same player (tournament scope `casino` or `all`, scoring
`wager` or `wins`), under the rules of CORE's casino rounds: only after the player joined, inside the tournament
window, `wager` sums stakes of at least `minBet`, `wins` sums wins. A row counts when its `currency` is the
tournament currency, or when the platform module currency table (`finance.moduleCurrency.<code>`,
`services/moduleCurrencyMap.js`) maps it to the tournament currency; its amounts are then converted at the table's
rate (`amount × rate`, `minBet` compared after conversion). A currency that is neither never scores. The table's
`tUSD` and `USDC` → `USD` rows are seeded in both tenancy modes (migrations `0012` in multi mode, `0019` in either).
Tenant isolation follows from the tenant context: a round reported for one operator never scores in another
operator's tournament. Migration `0017` builds the tenant unique index on existing installs.

Reporting twice is safe (the second report writes nothing), so a module may re-send rounds whose first report it
could not confirm: the NC module keeps a marker per round in its projection and a leased job re-sends the unmarked
ones in bounded batches (its `tournamentBackfill.js`).

## Tenant lifecycle hooks

A suspended or closed operator may still owe its players money held by a module (the non-custodial module's
channel sessions and vault balances). Two optional hooks let a module honour that without CORE knowing the product:

- **`windDownRoutes`.** Tenant host resolution (`resolveTenantHost`) refuses a `suspended` tenant with `503` and a
  `closed` one with `404`, except for a request under a `windDownRoutes` prefix of an installed module the tenant is
  entitled to. That request is bound to the tenant like any other, with `req.tenant.status` set to `suspended` or
  `closed`; the module refuses whatever it no longer serves (new deposits, new sessions) and serves the rest
  (withdrawals, closes, settlement callbacks). Matching uses `/api/` prefixes with segment boundaries, case-insensitive.
  A `provisioning` tenant is not affected.
- **`goLiveGates`.** `evaluateGoLiveChecklist(tenantId)` adds each gate of the entitled modules as
  `gates['<module>.<key>'] = { passed, detail, required?, module }`. `evaluate(tenant)` receives the lean tenant and
  answers `{ passed, detail?, required? }`; a gate that throws fails closed. Since `transitionTenantStatus` runs the
  checklist for every transition to `active`, a failing gate refuses both go-live and the resume of a suspended
  tenant (`409 CHECKLIST_INCOMPLETE`, the gate named); the platform `force` with a reason overrides, audited as before.

Without these hooks CORE behaves as before.

## Client manifest

`client/src/extensions/index.js` discovers default-exported manifests before rendering:

| Field / hook | Signature / value | Contract |
| --- | --- | --- |
| `key` | string | Unique module key. |
| `providers` | `[(element) => ReactNode]` | Wrap functions, outermost first. Rendered inside `I18nProvider` around `<App/>`. A wrapper may return `<ModuleProvider>{element}</ModuleProvider>`. Each wrapper must select tenant behavior itself, using the published product mode where needed. |
| `routeGroups` | `[{ path, element, hideSiteChrome? }]` | Own absolute prefixes such as `/nc/*`, with the module's layout in `element`. Rendered outside CORE `Layout`, within `BrowserRouter` and Suspense. `/` remains CORE's landing page. `hideSiteChrome` hides Navbar/BottomNav for that prefix and its descendants. Route authorization and tenant availability belong to the module element. |
| `navPredicates` | `[(item, mode) => boolean]` | All predicates must return true to retain an admin sidebar/search item. `mode` is the value from `useProductMode()`. These filter existing items; they do not grant access. |
| `custodialFeatures` | `{ featureKey: ['/api/prefix', …] }` | Adds feature keys for the CORE gate components and `custodialFeature` navigation property. Existing keys cannot be replaced. |
| `dictionaries` | `{ locale: { 'namespace.key': 'text' } }` | Flat entries for supported CORE locales, merged before first render and after lazy locale loading. Keep module translations in their own namespace. |
| `gameRoute` | `(slug, mode) => string \| null` | Where a CORE in-house game entry (`/games/<slug>`) leads for this tenant: an absolute in-app path such as the module's own play route, or `null` to keep `/games/<slug>`. `mode` is the value from `useProductMode()`; answer `null` until `mode.ready`. CORE resolves every in-house link (home and casino rows, search, favourites, recently played, hero slides) through `useGameHref()` and replaces a direct `/games/<slug>` visit with the answer (`InhouseGameRoute`, query and hash kept). While a module with `gameRoute` is installed and the mode is unknown, a direct visit renders nothing instead of the CORE launcher. The first non-null answer wins; protocol-relative or relative answers are ignored. |

`createClientExtensionRegistry({ registerDictionary?, registerFeatures? })` creates an isolated registry.
Its methods are `register(manifest)`, `wrapApp(element)`, `routeGroups()`, `hideSiteChrome(pathname)`,
`isNavVisible(item, mode)`, `hasGameRoutes()`, `gamePath(slug, mode)` and `keys()`. An empty registry returns the original app and no extra routes.

`registerDictionary(locale, entries)` is also exported by `client/src/i18n/index.js` for explicit registration
before rendering. Registration does not mark a lazy CORE locale as loaded or discard its dictionary.
The four `admin.productMode.*` messages belong to CORE and are available in all eight dictionaries.

For direct HTTP navigation and PWA navigation fallback, an installed client module also supplies
`client/src/premium/<name>/routes.json`: a JSON array of concrete absolute route patterns such as
`["/example", "/example/play/:game"]`. Build tools merge this metadata with CORE's routes without
importing module JSX or SDKs. List both variants of optional parameters explicitly; root overrides,
wildcards and query strings are rejected. Keep this list consistent with the module's route group.
Missing metadata contributes no routes; removing the module removes its patterns on the next build.

## CORE admin gates

`client/src/utils/custodialFeatures.js` maps admin features to the APIs they use. The server supplies the
disabled prefix list; the client does not carry an NC-specific copy. A feature is disabled when any of its
API paths is at or below a server-disabled prefix. Unknown features remain visible. Modules can add keys
with `registerCustodialFeatures(features)` before rendering.

- `useProductMode()` returns `{ ready, productMode, nonCustodial, isDisabled(feature) }`.
- `useCustodialFeature(feature)` returns `'enabled' | 'disabled'`.
- `<CustodialOnly feature="…" fallback={…}>` hides inline UI after a disabled response.
- `<CustodialRoute feature="…">` substitutes `<CustodialUnavailable/>` for an unavailable page.
- `filterNavGroups(groups, isHidden)` removes hidden items and empty groups; items may have a `custodialFeature` key.

Pending requests, network errors, unknown modes and custodial responses **show** features. Only a successful
noncustodial response with a matching disabled prefix hides them. CORE applies these gates to Wallet and
Casino Provider routes/navigation, dashboard wallet queues, module settings, casino live status, player
casino-grant actions and casino promotion panels. The server remains the enforcement boundary.

## Follow-up module work

T1.3 supplies the private module repository, its manifests, versioning and CI. T1.4 supplies the actual
NC prefix list, tenant-aware routers/providers, wallet authentication and profile collection. Its route
group should use `/nc/*`; taking over `/` needs a separate explicit product decision. Deployment stack
isolation and per-deployment job activation remain WP3/WP5. CORE adds no NC profile fields or wallet type
values in this API change. T1.6 adds the generic install, verify and remove scripts above; the module
documents its own installation, environment and version pinning.
