# 14 — Compliance Policy

Compliance rules are data, set at three levels and merged into one effective policy per operator (tenant):

```text
platform  →  jurisdiction(s) linked to the tenant  →  operator (the tenant itself)
```

Every rule is a **hard stop** and the **strictest value wins**. An operator can tighten what the platform or a jurisdiction requires, never loosen it. No country, licence or jurisdiction is named in code: the platform default and each jurisdiction ship as JSON data and can be changed through the platform API.

Every evaluation is written to an append-only, tenant-scoped **decision log** together with the policy version of each level that produced it.

## Rules

| Rule | Meaning | Merge across levels |
|---|---|---|
| `blockedCountries` | ISO 3166-1 alpha-2 codes; the action is refused when the subject's country is listed | union |
| `minimumAge` | Minimum age in whole years, checked against a known date of birth | maximum |
| `kycRequiredFor` | Actions (`deposit`, `withdraw`, `play`, `bet`) that need approved KYC | union |
| `allowedCurrencies` | Currencies allowed; missing means unrestricted | intersection (two disjoint lists leave nothing allowed) |
| `blockedProducts` | Product slugs refused (for example `sports`, `casino`) | union |
| `depositLimits.daily/weekly/monthly` | Mandatory caps on deposits per period, on top of the player's own responsible-gaming limits | minimum |
| `selfExclusionRequired` | Self-exclusion must be offered (go-live requirement) | OR |
| `geoBlock.mode` | Geo-block of the request's location ([below](#geo-block)): `off`, `report` or `enforce` | strictest (`enforce` > `report` > `off`) |
| `geoBlock.blockedRegions` | ISO 3166-2 codes (for example `UA-43`) refused by the geo-block; the countries are `blockedCountries` | union |
| `geoBlock.unknownCountry` | `allow` or `deny` when the request's country is unknown | `deny` wins; no level: `deny` |
| `geoBlock.unknownRegion` | `allow` or `deny` when the country has blocked regions but the request's region is unknown | `deny` wins; no level: `deny` |
| `walletScreening.mode` | Wallet screening of crypto addresses ([below](#wallet-screening)): `off`, `report` or `enforce` | strictest (`enforce` > `report` > `off`) |
| `walletScreening.tron` | A TRON (TRC20) address whose provider cannot screen TRON ([below](#tron-trc20)): `monitor` or `enforce`; `enforce` only on an operator level with a TRON-capable provider | stated `enforce` wins, then a legacy `enforce`; no level: `monitor` |

A missing value means "no opinion at this level". Because every merge is monotonic (union, maximum, minimum, intersection, OR), the order of levels does not matter and an operator value that is looser than the platform or a jurisdiction simply has no effect.

Actions: `register` (registration and age confirmation), `deposit`, `withdraw`, `play` (game launch), `bet`.

### KYC rule and the KYC module

`kycRequiredFor` applies while KYC is operated on the install, with the same switches as the existing withdrawal gate: with the `kyc-verification` module disabled, or "KYC enabled" switched off, the requirement is not enforced; an unreadable module or licence state follows `KYC_FAILURE_POLICY` (`block` by default). A jurisdiction that requires KYC therefore also needs the KYC module enabled for that operator; the go-live checklist (T8.3) is where that is verified.

## Levels and versions

Policies are stored in the `compliancepolicies` collection. Each change appends a new document; nothing is updated in place.

| Level | Scope key | Written by |
|---|---|---|
| Platform | `platform` | Platform staff (`/api/platform/compliance/platform-policy`) |
| Jurisdiction | `jurisdiction:<Jurisdiction _id>` | Platform staff (`/api/platform/compliance/jurisdictions/:id/policy`) |
| Operator | `operator:<Tenant _id>` | The operator's staff (`/api/admin/compliance/policy`) |

- `version` starts at 1 and increases by one per change of the same scope; the highest version is current. A unique index on `(scopeKey, version)` makes a concurrent writer fail with `409 POLICY_VERSION_CONFLICT`. Writers may send `expectedVersion` (the version they last read; `0` when none exists) as an optimistic lock.
- Jurisdictions come from the existing `Jurisdiction` catalogue; a tenant is linked to them through `Tenant.jurisdictionIds`. All linked jurisdictions apply (strictest wins across them). A caller may narrow evaluation to one linked jurisdiction (`resolvePolicy({ tenantId, jurisdictionId })`).
- A tenant id with no `Tenant` document has no jurisdiction links; the platform level and any stored operator level still apply.
- A linked jurisdiction without a stored policy contributes no rules and is reported with `version: null`, so the gap shows in every decision.
- When no platform policy is stored, the shipped platform default applies as **version 0**. It reproduces the behaviour before the resolver: 18+ at registration and age confirmation, approved KYC before withdrawal, nothing else.
- The effective policy is cached per tenant for 30 seconds; a write in the same process clears the cache. In a multi-process install another process sees a change within 30 seconds.

## Decision log

Collection `compliancedecisions`, tenant-owned, append-only (updates and deletes are refused by the model). One row per evaluation:

| Field | Content |
|---|---|
| `tenantId` | Operator |
| `action`, `allowed` | What was decided |
| `reasons[]` | `{ code, rule }`, for example `{ code: 'COUNTRY_BLOCKED', rule: 'blockedCountries' }` |
| `policyVersions` | `{ platform, jurisdiction: [{ id, code, version }], operator }` |
| `subjectType`, `subjectId` | `player` and the user id, or `none` (registration, before the account exists) |
| `source` | Enforcement point, for example `auth.register`, `bank.deposit`, `kyc.withdraw` |
| `createdAt` | Time of the decision |

No personal data beyond ids is stored: no date of birth, country, amount or document data. Indexes: `(tenantId, createdAt)`, `(tenantId, subjectId, createdAt)`, `(tenantId, action, allowed, createdAt)`.

Evaluation fails closed: if the policy cannot be read or the decision cannot be logged, the action is refused (`503 COMPLIANCE_POLICY_UNAVAILABLE` or the database error). Before the default tenant exists (a fresh single install during setup) there is nowhere to log, and the decision is returned unlogged with one warning line.

Reason codes: `COUNTRY_BLOCKED`, `REGION_BLOCKED`, `REGION_UNKNOWN`, `COUNTRY_UNKNOWN` (geo-block), `WALLET_SCREENED_OUT`, `WALLET_SCREENING_UNAVAILABLE`, `SCREENING_UNSUPPORTED_CHAIN` (wallet screening), `AGE_BELOW_MINIMUM`, `KYC_REQUIRED`, `CURRENCY_NOT_ALLOWED`, `PRODUCT_BLOCKED`, `DEPOSIT_LIMIT_EXCEEDED`. Gate errors returned to players: `403 AGE_NOT_ELIGIBLE` (`422` at registration and age confirmation, as before), `403 KYC_REQUIRED`, `403 LIMIT_EXCEEDED`, otherwise `403 COMPLIANCE_BLOCKED`; `details.reasons` and `details.decisionId` identify the logged decision.

## Geo-block

`server/src/compliance/geo/` with the middleware `server/src/middleware/geoBlock.js` (`geoBlock(action)`; product modules use it through their CORE bridge). Per request, the request tenant's effective policy says whether and what is blocked; where the request comes from is read as follows.

- **Mode** (`geoBlock.mode`): `off` checks nothing (the default: no level says otherwise, which keeps the platform default's behaviour); `report` logs what would be refused and lets it through; `enforce` refuses with `403 GEO_BLOCKED` in the platform error envelope. A jurisdiction or operator can switch it on or tighten it; an operator cannot switch off what a higher level enforces.
- **Lists**: the policy's `blockedCountries` and `geoBlock.blockedRegions`. With `geoBlock.unknownRegion: deny` (the default once the geo-block is on) a visitor from a country that has blocked regions is refused when the region is unknown. Cloudflare's `XX` (no data) and `T1` (Tor) count as unknown. No list ships enforced: which jurisdictions to exclude is for the operator's licensing counsel, recorded as a policy version.
- **Country source**: Cloudflare's `CF-IPCountry` (and `cf-region-code`, which needs Cloudflare's "Add visitor location headers" managed transform) is used only when the **platform** trusts it, a platform-level setting because it is a fact about the infrastructure: `trustCountryHeader` and an optional `trustedProxyCidrs` list (the header counts only when the direct TCP peer of the Node process is on it). Stored as platform `Setting` rows `geo.*` and written through `PUT /api/platform/compliance/geo-settings`; the server environment (`GEO_TRUST_CF_HEADER`, `GEO_TRUSTED_PROXY_CIDRS`) is the fallback; tenant rows with the same key are never read. Trust the header only when the origin can be reached through Cloudflare alone (firewall to Cloudflare's ranges, authenticated origin pulls or a tunnel): anyone who reaches the origin directly can send any header. Without a trusted header (not trusted, not from a trusted proxy, or simply absent) the local GeoIP database is asked; see [GeoIP fallback](#geoip-fallback). Without one the country is unknown and `geoBlock.unknownCountry` decides.
- **Actions**: gated `register`, `deposit`, `play`, `bet`; exempt `login`, `withdraw`, `close`, `dispute`, `exit` (never checked, so a player in or travelling to a blocked jurisdiction can always take their money out; signing in stays open because withdrawals need a signed-in player).
- **Log**: a refusal (enforce) or would-be refusal (report) is a decision-log row (`source: geo.<action>`, `allowed: false` in enforce, `allowed: true` with the rule suffixed ` (report)` in report mode) with the policy versions, and one server log line `[geo-block] blocked tenant=<id> action=<action> reason=<code> country=<cc> region=<code> source=<cf-header|…|none> user=<id>`. The IP address is not logged. An allowed request writes nothing.
- **Fail closed**: an unreadable policy or a malformed platform setting refuses the gated request (`503`; `GEO_CONFIG_INVALID` for the setting).
- **Where it is applied in CORE**: email registration (`POST /api/auth/register`), the sign-ups of the other login methods, `POST /api/transactions/deposit` and the player game launches; see [Enforcement points](#enforcement-points). A Google, Telegram or wallet login is checked only when it would **create** an account (`register`); signing in to an existing account, or the automatic link of an existing account whose e-mail both sides verified, is a login and is never geo-blocked, as for e-mail login. A refused provider sign-up returns to the client with `/auth/callback?error=geo_blocked` (Google, Telegram) or `403 GEO_BLOCKED` (wallet).

### GeoIP fallback

`GEOIP_DB_PATH` (server environment, optional) names a local MMDB **country** database. Unset, nothing changes: the country is unknown unless a trusted header gives it. Set, the database is read with the `mmdb-lib` reader (MIT, no dependencies) and looked up with the request's client address `req.ip`, which is what Express's `trust proxy` setting (`TRUST_PROXY`) accepts from `X-Forwarded-For`; the raw header is never read by the geo-block. A trusted country header always wins over the database. Behind a CDN, `req.ip` is the player's address only when `TRUST_PROXY` covers the CDN hop; otherwise use the CDN's country header.

- **Reload**: the file's modification time and size are checked at most once a minute; a changed file is re-read without a restart. A file that is missing or does not open as a country database keeps the database already loaded (or "unknown" when none is) and is logged once per error.
- **Data**: DB-IP's **IP to Country Lite** (monthly, CC BY 4.0). Attribution required: **"IP geolocation by DB-IP"** with a link to https://db-ip.com. When a DB-IP country database is loaded, `GET /api/branding` returns `geoipAttribution: true` and CORE's client renders the attribution link automatically in the site footer and legal pages (operators using a custom front end must show it themselves). GeoLite2-Country or a commercial country database in the same format also works (`country.iso_code`). No database is in the repository or the image; each install downloads its own.
- **Update**: `node scripts/geoip-update.mjs --out <file.mmdb> [--month YYYY-MM]` downloads the current month's file (the previous month's while the current one is not yet published), unpacks it, checks that it opens as a country database, writes it beside the target and renames it over the target (the server never reads a half-written file), and prints the build date. Nothing is replaced when a step fails (non-zero exit). Monthly cron example, a few days into the month:

  ```
  17 4 3 * *  cd /path/to/install && node scripts/geoip-update.mjs --out /path/to/geoip/country.mmdb
  ```

- **Status**: `GET /api/platform/compliance/geo-settings` also returns `geoip: { configured, loaded, databaseType, buildDate, error }` (never the path).
- Why an environment variable and not a platform setting: the database path is a fact of the server's file system, decided at deployment; a path written through an API would let an account make the server read any file it names.

## Wallet screening

`server/src/compliance/screening/`: sanctions / blockchain-analytics screening of crypto wallet addresses, used by
CORE's custodial crypto routes and available to product modules through their CORE bridge.

- **Mode** (`walletScreening.mode`): `off` asks nobody (the default: no level says otherwise, so existing installs
  are unchanged); `report` screens and logs what would be refused, and lets it through; `enforce` refuses with
  `403 SCREENING_DENIED`, or `503 SCREENING_UNAVAILABLE` when no trustworthy answer exists. A provider outage never
  revokes, reverses or credits anything.
- **Two layers.** The platform's optional provider is asked first, then the operator's own; a refusal by either is
  a refusal (the operator's provider can only refuse more).
- **Where it applies** (CORE): the destination of `POST /api/crypto/withdraw-request` (`withdraw`, before anything
  is debited) and the source address of each new transfer found by `POST /api/crypto/check-deposit` (`deposit`).
  The money of a deposit is already on chain, so a screened-out source is not refused: the deposit is recorded
  with status `screening_held` and not credited (listed under `screeningHeld` in the answer); a transfer without
  a screenable source address is held the same way in `enforce`. A provider outage stops the whole check (`503`)
  before anything is credited; the next check looks again.
- **Releasing or returning a held deposit** (finance staff, admin panel Wallet → Screening holds):
  `GET /api/admin/crypto/screening-holds?state=held|released|returned` (`admin:transactions:read`) lists the
  tenant's holds with a count per state. `POST /api/admin/crypto/screening-holds/:id/release` (`{ note? }`,
  `admin:transactions:write`) credits the deposit as a normal deposit: the `held → credited` claim, the balance
  credit and the `crypto_deposit` ledger row (key `crypto_deposit_<txHash>`, the same key the automatic credit
  uses, so one transfer is credited at most once) commit together, and the responsible-gaming deposit counters
  are updated. `POST /api/admin/crypto/screening-holds/:id/return` (`{ reason }`, required) marks it `returned`
  and never credits it; sending the USDT back on chain is the operator's own step outside the platform. Both are
  idempotent (a repeat answers the first outcome with `duplicate: true`; the opposite action answers
  `409 SCREENING_HOLD_RESOLVED`), blocked for the demo admin, tenant-scoped (another tenant's id is `404`) and
  written to the admin audit log (`CRYPTO_SCREENING_HOLD_RELEASE` / `CRYPTO_SCREENING_HOLD_RETURN`, with the
  decision, the reason or note and the amount). The decision is stored on the deposit (`screeningReview`:
  `decision`, `reason`, `by`, `at`, `transactionId`). A noncustodial tenant's release answers
  `410 CUSTODIAL_DISABLED`. Held deposits count in the admin crypto queue badge.
- **Addresses.** EVM (`0x` + 40 hex digits) and TRON (`T` + 33 base58 characters). Each provider declares the
  kinds it can screen (`PROVIDER_ADDRESS_KINDS` in `config.js`): the Sanctions Oracle EVM only; Chainalysis
  (both APIs), TRM (`chain` `tron` chosen automatically), Elliptic and the mock EVM and TRON. A layer asked about
  an address its provider cannot screen answers `SCREENING_UNSUPPORTED_CHAIN` without calling the vendor; what
  happens next is [TRON (TRC20)](#tron-trc20).
- **Log.** A refusal (enforce) or would-be refusal (report) is a decision-log row (`source: screening.<action>`,
  reason `WALLET_SCREENED_OUT`, `WALLET_SCREENING_UNAVAILABLE` or `SCREENING_UNSUPPORTED_CHAIN`, rule
  `walletScreening.<platform|operator>.<provider>`, ` (report)` appended in report mode) with the policy versions,
  and one server log line with the tenant, the action, the layer, the provider and the account id. Provider
  credentials are never logged. The decision log is read through `GET /api/admin/compliance/decisions`.
- **Fail closed.** A provider error, a timeout (`SCREENING_TIMEOUT_MS`, default 5000), a non-2xx status, an answer in
  an unexpected shape or a misconfigured layer refuses (`SCREENING_UNAVAILABLE`). `SCREENING_FAIL_MODE=open`
  exists for local development and is ignored with `NODE_ENV=production`. Answers are cached per layer
  (`SCREENING_CACHE_TTL_SECONDS`, default 900; `SCREENING_CACHE_MAX`, default 10 000); errors are not cached.

### TRON (TRC20)

CORE's custody is TRC20, and the production default provider (the Sanctions Oracle) cannot screen TRON. The policy
rule `walletScreening.tron` decides what a TRON address does at a layer whose provider cannot screen it (only
when `walletScreening.mode` is not `off`):

- **`monitor`** (the default): that layer is skipped. The decision log gets a row with reason
  `SCREENING_UNSUPPORTED_CHAIN`, `allowed: true`, rule `walletScreening.<layer>.<provider>.tron (monitor)`, and the
  deposit or withdrawal goes on. A layer that can screen TRON still screens it (a refusal by it is a refusal). The
  guard's answer for such a request is `outcome: unsupported_chain`.
- **`enforce`**: the missing answer counts like an outage: `503 SCREENING_UNAVAILABLE` in `mode: enforce`
  (logged `SCREENING_UNSUPPORTED_CHAIN`), logged and let through in `report`.

Who may choose `enforce`:

- Only an **operator** policy (`PUT /api/admin/compliance/policy`): the platform and jurisdiction levels answer
  `400 SCREENING_TRON_ENFORCE_OPERATOR_ONLY`, because each operator's own provider decides whether TRON can be
  screened.
- Only while that operator's layer has a TRON-capable provider that is fully configured (a TRM provider without
  its key does not count) and the platform layer is off (`none`) or TRON-capable. Otherwise the write is refused
  with `409 SCREENING_TRON_VENDOR_REQUIRED` and nothing is stored, so no operator ends up with every TRON deposit
  answering 503.
- The reverse move is refused too: a screening settings `PUT` (operator or platform) that would turn a
  TRON-capable layer into one that is not, while an affected operator's effective policy is `mode: enforce` with
  `tron: enforce`, answers `409 SCREENING_TRON_VENDOR_REQUIRED`.

A policy write that states `mode: enforce` and no `tron` stores `tron: monitor`. **Legacy:** a level stored
before the rule existed (`mode: enforce`, no `tron`) reads as `enforce` and keeps its behaviour: with no
TRON-capable provider every TRON deposit and withdrawal answers 503, as before. Re-saving that level without a
`tron` value keeps it legacy (an unrelated edit never changes how TRON is screened); stating `tron: monitor` (or
configuring a TRON-capable provider) ends it. Nothing is migrated.

The operator's screening settings view (`GET /api/admin/compliance/screening`) answers `status.tron`:
`{ capable, reason, mode, rule, source: policy|legacy|default, warning }`. `warning` is set (and repeated in
`status.warnings`) when TRON is enforced without a TRON-capable provider (every TRON request refused) or when
TRON addresses are only recorded as `SCREENING_UNSUPPORTED_CHAIN`. The platform view answers
`status.tron: { capable, reason }` for the platform layer.

**Admin panel.** Compliance → **Wallet screening** (`/admin/compliance?tab=screening`) shows the operator's
provider and screening mode, whether the provider can screen TRON (with the reason when it cannot), the effective
TRON rule and where it comes from (policy, legacy, default) and the warning, and sets the operator's own rule
(`monitor` / `enforce`) through `PUT /api/admin/compliance/policy`, keeping the rest of the operator policy as it
is. `enforce` can be chosen only while `status.tron.capable` is true; when the API refuses it anyway (the provider
changed meanwhile) the page shows the API's `409 SCREENING_TRON_VENDOR_REQUIRED` message. Provider and credentials
are still set through the screening settings API.

**Before go-live: confirm TRON coverage with the vendor.** Which providers can screen TRON
(`PROVIDER_ADDRESS_KINDS`) is declared from the vendors' public documentation, not tested against a live
account. Before an operator that screens wallets takes TRC20 deposits or withdrawals, confirm with the screening
vendor, in writing, that the contracted product covers TRON addresses, and check the request format and the risk
mapping for TRON with the compliance officer. Until then treat TRON as unscreened (`monitor`): a vendor answer of
an unsupported chain is an outage, which under `enforce` refuses every TRON request.

### Providers

| `provider` | What it asks | Needs |
|---|---|---|
| `chainalysis-oracle` | The Chainalysis Sanctions Oracle contract, on chain: `isSanctioned(address)` (selector `0xdf592f7d`) through `eth_call`. Sanctions designations only, EVM addresses only. **The production default** of an operator layer with no provider set | An RPC URL for the oracle's chain; no account or key |
| `chainalysis-sanctions` | Chainalysis Sanctions Screening API | `apiKey` |
| `chainalysis-risk` | Chainalysis Address Screening (risk rating: `Severe` → blocked, `High` → review) | `apiKey` |
| `trm` | TRM Labs address screening (sanctions or `Severe` ownership → blocked, `High` → review) | `apiKey`; `chain` for EVM addresses (default `arbitrum`) |
| `elliptic` | Elliptic AML wallet screening (risk score ≥ `ellipticBlockScore` (8) → blocked, ≥ `ellipticReviewScore` (5) → review) | `apiKey`, `apiSecret` |
| `mock` | A static red list (`denylist.json` + `SCREENING_DENYLIST`) | Development, tests and testnet demos only |
| `none` | Nobody | Platform layer only: switched off |

`review` refuses unless the layer's `reviewAction` is `allow`. The vendor request shapes and the risk mappings are
starting points to be confirmed against each vendor's current reference and set with the compliance officer.

**Sanctions Oracle.** The contract address per chain id is data (`providers/oracleAddresses.js`, with its source):
today Arbitrum One (`42161`, `0x40C57923924B5c5c5455c48D93317139ADDaC8fb`). It is not deployed on Arbitrum Sepolia.
The oracle's chain is the layer's `oracleChainId`, else `SCREENING_ORACLE_CHAIN_ID`, else `42161`; a chain without an
entry makes the layer misconfigured (every screening refused, with the reason in the log and in the settings
API's `status.misconfigured`). The RPC URL is the layer's `rpcUrl` (stored encrypted), else the platform's
`SCREENING_ORACLE_RPC_URLS` (`<chainId>=<url>,…`). The oracle's list is the same on every chain it is deployed to,
so the chain it is read on is a configuration choice, not the chain the player uses.

**Production guard.** With `NODE_ENV=production` the mock is refused (the layer is misconfigured) unless the platform
sets `SCREENING_ALLOW_MOCK_IN_PRODUCTION=testnet-demo` (that exact value) and the caller screens for a known testnet
chain (`421614`, `11155111`, `31337`); CORE's custodial routes have no chain, so the override never applies to them.
A malformed operator setting never throws: it makes that operator's layer misconfigured, which refuses screening only.

### Settings

| Layer | Stored as | Written through | Environment fallback |
|---|---|---|---|
| Operator | `Setting` rows `screening.<field>`, `scope: tenant`, the tenant's id | `GET` / `PUT /api/admin/compliance/screening` (tenant staff, `admin:settings:read` / `admin:settings:write`; audited `SCREENING_SETTINGS_UPDATED`) | `SCREENING_<FIELD>`, single mode only; in multi mode an operator's settings are its own rows only |
| Platform | `Setting` rows `platformScreening.<field>`, `scope: platform` | `GET` / `PUT /api/platform/compliance/screening-settings` (`platform:tenants:manage`; audited `PLATFORM_SCREENING_SETTINGS_UPDATED`) | `PLATFORM_SCREENING_<FIELD>` |

Fields: `provider`, `apiKey`, `apiSecret`, `rpcUrl` (these three encrypted with `OPERATOR_SECRET_ENCRYPTION_KEY` and
answered masked), `baseUrl`, `chain`, `reviewAction` (`deny` | `allow`), `ellipticReviewScore`, `ellipticBlockScore`,
`oracleChainId`. A `PUT` body carries any of them; an empty or missing secret leaves the stored one, `clear:
['apiKey'|'apiSecret'|'rpcUrl']` removes it. Both answers include `status.provider` and `status.misconfigured`. A
change takes effect on the next screening without a restart: the stores cache for 30 s, but a `PUT` drops the
layer's copy (the operator layer for that tenant only) in every store of the process at once, a product module's
stores built with CORE's factories included, and publishes the change on the shared store's channel
`compliance:screening-settings:invalidate` (Redis with `REDIS_URL`) so every other app server drops it too
(`notifyScreeningSettingsChanged`, `server/src/compliance/screening/settings.js`). A missed message falls back to the
30 s expiry. Each layer has its own cache.

## Shipped policy data

`server/src/compliance/policies/`:

- `platform-default.json` — the platform default described above.
- `jurisdictions/*.json` — one file per jurisdiction: the `Jurisdiction` catalogue entry (`code`, `name`, `requirements`, …) and its first policy. `cw.json` is **Curaçao** (ISO code `CW`), the first licence candidate: 18+, approved KYC before withdrawal, self-exclusion must be offered. Country restrictions and deposit caps are left to the licence terms and legal review; record them as a new version through the platform API.

Migration `0011` (`compliance-001-policies`, multi mode only) seeds this data and builds the decision-log indexes. It is idempotent: an existing catalogue entry with the same code and any existing policy are left untouched; only missing ones are created at version 1. Single-operator installs defer it (as with `0009` and `0010`) and use the shipped default as version 0; the migration runs when the install switches to multi mode.

Adding a jurisdiction: add a JSON file (it is seeded on the next migration run of a fresh install) or create the catalogue entry and `PUT` its policy through the platform API.

## API

Platform-only (`/api/platform`, platform staff, permission `platform:tenants:manage`):

| Method | Path | Body | Purpose |
|---|---|---|---|
| GET | `/compliance/platform-policy` | | Current platform policy (version 0 shipped default when none is stored) and history |
| PUT | `/compliance/platform-policy` | `{ rules, note?, expectedVersion? }` | New platform version |
| GET | `/compliance/jurisdictions/:jurisdictionId/policy` | | Current jurisdiction policy and history |
| PUT | `/compliance/jurisdictions/:jurisdictionId/policy` | `{ rules, note?, expectedVersion? }` | New jurisdiction version |
| GET | `/compliance/tenants/:id/policy` | | A tenant's effective policy, levels and versions |
| PUT | `/compliance/tenants/:id/jurisdictions` | `{ jurisdictionIds }` | Link a tenant to catalogue jurisdictions |
| GET | `/compliance/geo-settings` | | Geo-block platform setting: is the country header trusted, the trusted proxy list, and where each value comes from (`db`, `env`, `unset`); `geoip`: whether a GeoIP database is configured and loaded, its type and build date |
| PUT | `/compliance/geo-settings` | `{ trustCountryHeader, trustedProxyCidrs? }` | Write it (a malformed CIDR is `400`); audited `GEO_TRUST_SETTINGS_UPDATED` |
| GET, PUT | `/compliance/screening-settings` | see [Wallet screening](#settings) | The platform's own wallet screening provider |

Tenant admin (`/api/admin/compliance`, staff token; partner staff refused; platform staff read-only unless they hold a platform write grant):

| Method | Path | Permission | Purpose |
|---|---|---|---|
| GET | `/policy` | `admin:settings:read` | Effective policy, every level and the operator history |
| PUT | `/policy` | `admin:settings:write` | New operator version `{ rules, note?, expectedVersion? }`; the response shows the resulting effective policy |
| GET | `/decisions?limit=&subjectId=&action=` | `admin:settings:read` | Newest decisions of this operator |
| GET, PUT | `/screening` | `admin:settings:read` / `admin:settings:write` | The operator's own wallet screening provider and credentials ([Wallet screening](#settings)) |

Writes are audited (`COMPLIANCE_POLICY_UPDATED`, `TENANT_JURISDICTIONS_UPDATED`). Invalid bodies return `400 VALIDATION_ERROR`.

## Enforcement points

Wired:

| Point | Action | Rules evaluated |
|---|---|---|
| `POST /api/auth/register` | `register` | geo-block; minimum age (from the date of birth, when given) |
| Google and Telegram callbacks (`GET /api/auth/google/callback`, `GET /api/auth/telegram/callback`), `POST /api/auth/wallet/login` | `register` | geo-block, only when the login would create an account |
| Player game launch: `POST /api/igames/game/launch` (casino aggregator), `POST /api/inhouse-provider/launch` (in-house provider; the provider session is opened with the launch token issued only here) | `play` | geo-block (`GAME_LAUNCH_ROUTES` in `middleware/geoBlock.js`, mounted in `app.js` after authentication) |
| `POST /api/auth/age-confirm` | `register` | minimum age (from the date of birth, when given) |
| `POST /api/bank/deposit`, `POST /api/transactions/deposit` | `deposit` | minimum age, KYC, deposit caps (facts are loaded only when the policy needs them); geo-block on `/api/transactions/deposit` |
| Product module routes (money in, play, a first sign-in that creates an account) | `register`, `deposit`, `play` | geo-block, through the module's CORE bridge |
| `POST /api/crypto/withdraw-request` (destination), `POST /api/crypto/check-deposit` (source of each new transfer) | `withdraw`, `deposit` | wallet screening |
| Withdrawal KYC gate (`/api/bank/withdraw`, `/api/transactions/withdraw`, `/api/crypto/withdraw-request`, chat tip cash-out) | `withdraw` | KYC |

Follow-up (not wired yet):

- Game launch and bet placement: `play`/`bet` with `blockedProducts` and KYC (the geo-block is wired on game launch). The 18+ consent gate (`ageGate.js`) still checks only that a consent record exists; a minimum age above 18 is enforced only where a date of birth is known.
- Geo-block on CORE's other money-in routes (`/api/bank/deposit`, Slikair and crypto deposits) and on bet placement. A declared country on the account (CORE's `User` has none). Region (ISO 3166-2) from the GeoIP database: the country database has no regions, so with `geoBlock.blockedRegions` set a GeoIP-resolved country with blocked regions counts as region unknown.
- `allowedCurrencies` at wallet, deposit-currency and crypto-network selection.
- Slikair and crypto deposit routes, and payment-method restrictions from the `Jurisdiction` catalogue (`allowedPaymentMethods`).
- Cross-operator hard stops (self-exclusion across operators): T2.4. Shared sanctions screening is the platform
  wallet screening layer above.
- Go-live checklist item "jurisdiction policy set" and KYC module enabled where required: T8.3.
- Retention and archiving of the decision log.
- Console and admin-panel screens for the API above.
