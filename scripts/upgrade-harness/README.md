# Upgrade Harness, Sanitiser and Scanner

Offline upgrade verification toolset for `vip90-bet-core`. Restores a legacy database snapshot (or builds a synthetic pre-tenancy install), runs the real migration runner (`server/migrations/runner.js`), verifies data/index invariants, and provides deterministic PII/secret sanitisation and cleanliness scanning.

## Safety Rules

1. **Test databases only (`guard.mjs`):** Every entry point calls `assertSafeTestUri(uri)` before connecting, restoring, scanning, or dropping a database. When `scripts/lib/testDbGuard.mjs` is present (task T0.1), its `assertTestDatabaseUri(uri, process.env)` is authoritative; otherwise the local fallback enforces:
   - `NODE_ENV=production` is refused,
   - `mongodb://` URIs on loopback hosts only (`127.0.0.1`, `localhost`, `::1`),
   - database name must contain `test` and must not be `admin`, `local`, or `config`.
2. **External fixture storage (`$UPGRADE_FIXTURES_DIR`):** Binary or dumped snapshot archives live **outside** this repository in `$UPGRADE_FIXTURES_DIR` and must **never** be committed to git.
3. **Cleanliness gate:** `sanitise.mjs` runs `scan.mjs` against the staged archive before moving it into place and refuses to write the output archive if any finding is reported.

## Tools

All scripts are zero-new-dependency Node ESM modules. They use `mongodump` / `mongorestore` CLIs automatically when installed on `PATH`, and fall back to the `mongodb` driver (lossless EJSON + index definitions) when those CLIs are absent.

### `restore.mjs`

Restores an archive (`mongodump --archive[.gz]`, `mongodump --out` directory, or portable driver archive) into a fresh local test database:

```bash
node scripts/upgrade-harness/restore.mjs "$UPGRADE_FIXTURES_DIR/l1.archive.gz" \
  "mongodb://127.0.0.1:27017/vip90_upgrade_test"
```

### `run.mjs`

Restores an archive (or builds a named synthetic fixture), runs pending migrations through the real migration runner in `single` mode (and optionally switches to `multi` mode afterwards), runs assertion modules, prints a report, and exits `1` on failure:

```bash
# Run against synthetic fixture L1 (single mode, then switch to multi mode)
node scripts/upgrade-harness/run.mjs \
  --fixture legacyBet2026_10 \
  --uri "mongodb://127.0.0.1:27017/vip90_upgrade_test" \
  --multi

# Run against an external archive in $UPGRADE_FIXTURES_DIR
UPGRADE_FIXTURES_DIR=/path/to/external-fixtures \
  node scripts/upgrade-harness/run.mjs \
  --archive l2-sanitised.archive.gz \
  --uri "mongodb://127.0.0.1:27017/vip90_upgrade_test"
```

Options:
- `--archive <path>` — snapshot archive path (resolved directly or inside `$UPGRADE_FIXTURES_DIR`)
- `--fixture <name|path>` — synthetic fixture module (e.g. `legacyBet2026_10`)
- `--uri <mongodb://...>` — disposable loopback `*test*` database URI
- `--multi` — run `single` mode first, then switch to `TENANCY_MODE=multi` and run deferred multi-mode migrations
- `--stop-after <N>` — stop after `N` applied migrations (interruption/resume testing)
- `--skip-restore` — run migrations without resetting the target database
- `--assert <module>` — additional assertion module exporting `runAssertions({ db, mode })`
- `--driver` / `--cli` — force driver fallback or `mongodump`/`mongorestore` CLI backend
- `--no-modules` — CORE's migrations only (an install without product modules); by default the migrations of every installed product module (manifest `migrationsDir`, `<moduleKey>:<file>`) run too
- `--hashes` — add a per-collection document hash to the reported state (see U6 below)
- `--list` — apply nothing: print the runner's list-mode report (`applied` / `pending` / `deferred` with reason / `beyondTarget` / `unknown`), the same as `node server/scripts/migrate.js --list`
- `--json` — output JSON report

`runUpgrade()` also takes `env` (extra environment for both passes, e.g. a module's legacy configuration) and `listBefore` (record the list-mode report before each pass in `report.listed`).

### `suite.mjs` — the mandatory upgrade suite (`npm run test:upgrade`)

Runs acceptance rows U1–U8 (`ACCEPTANCE_TEST_MATRIX.md` § U) through `run.mjs` on this checkout's isolated test MongoDB (`sh scripts/test-env.sh up`; `TEST_MONGO_URI` or `.test-mongo/env`, outside CI it refuses to start without one) and prints a JSON summary (`--json-out <file>` writes it too). Exit code 1 on any failed row.

| Row | Snapshot | What runs | Checks |
|---|---|---|---|
| U1 | L1 | upgrade in single mode | every CORE migration applies or defers as designed (`assertions/migrationExpectations.mjs`: a new CORE migration must be classified there), every module migration applied or deferred once; no error, no `E11000`; default assertions; the legacy super admin (staff login) and a legacy player (player login) sign in through the real controllers (`assertions/legacyAccounts.mjs`) |
| U2 | L2 | same on the production snapshot | as U1 (sanitised accounts, `FIXED_TEST_PASSWORD`); an in-house round (provider callback debit + settle through `createApp()`) succeeds for a legacy account and for one without `tenantId` after the repair `restampTenantId()` (`server/scripts/tenancy-restamp.mjs`) stamped it, and a second repair run finds nothing (`assertions/inhouseRound.mjs`; skipped, never passed, when the in-house provider is not installed) |
| U3 | L1, L2 | switch to multi mode | `0009` platform bootstrap runs now; global User identity uniques dropped, tenant compounds present; documents of every collection outside the designed writes (migrations, permissions, roles, settings, compliance policies, jurisdictions) unchanged; no index dropped besides the User identity uniques |
| U6 | L1, L2 | each pass stopped after N applied migrations (`--stop-after`; N = 1, the middle, the last but one), then rerun | same collection counts, index definitions and document hashes as the uninterrupted run |
| U6b | L1, L2 | the complete upgrade run twice | nothing applied, same end state |
| U7 | L1, L2 | list mode before and after each pass | the list taken before predicts the pass (CORE exact; a module migration listed deferred may apply when an earlier migration of the pass creates its precondition and the module does not declare it in `establishedBy`; one that does is listed pending `after` that migration), the list taken after matches the migrations collection, nothing pending, no unknown record |
| U8 | L2 | previous release (`--prev-ref`, default `origin/main`) booted on the upgraded database (`rollback.mjs`) | after a single-mode upgrade it must start and answer `/api/health` (db up); after the multi switch it must start, or the one-way step must be stated in the release notes / upgrade docs |

Every row runs with CORE's migrations only (`modules=none`) and, when product modules are installed in the checkout, with theirs (`modules=installed`). Each snapshot × variant runs in its own process; every multi-mode pass runs in a fresh process started with `TENANCY_MODE=multi` (Mongoose compiles index definitions once per process; a process compiled for single mode would rebuild User's global uniques, which an upgraded install never does because it restarts in multi mode).

**Document hashes (U6).** `collectDbState(db, { hashes: { since } })` hashes each collection's documents in canonical form; values a migration takes from the clock or a random source are placeholders (ObjectIds and dates at or after `since`, ids embedded in strings, bcrypt hashes, `enc:vN:` ciphertexts), and the G3 backfill's `progress` entries for empty collections are dropped (which empty collections exist depends on the models already loaded). Everything else must match byte for byte. Every state compared with the reference run is hashed with the reference run's `since` (its start): a legacy date after it, such as a sports event's future `startTime`, is then a placeholder on both sides, and every write of a later run falls after it as well. A per-run `since` made the L2 U6 rows depend on the clock (events starting between the two runs' starts).

**L2.** `--l2 <file>`, `$UPGRADE_L2_ARCHIVE`, or the newest `L2-*.archive[.gz]` in `$UPGRADE_FIXTURES_DIR`; never inside the repository. Without it the L2 rows are reported as skipped (`--require-l2` makes that a failure, `--synthetic-only` skips L2 on purpose). CI runs `npm run test:upgrade -- --synthetic-only` (job `upgrade suite (synthetic)`): L1 through U1, U3, U6, U6b, U7, CORE only. L2 stays local and manual:

```bash
sh scripts/test-env.sh up
UPGRADE_FIXTURES_DIR=/path/outside/the/repo npm run test:upgrade
```

**Another snapshot.** `--fixture <path> [--assert <path>]` runs the same rows on a synthetic fixture module instead of L1/L2 (a product module's legacy database). The fixture may export `SNAPSHOT_LABEL` and `UPGRADE_ENV` (environment of every pass); the assertion module may export `SINGLE_ROW` / `MULTI_ROW` (row ids of its single-mode upgrade and multi switch), `assertSingle(ctx)` / `assertMulti(ctx)` (run on separate upgraded databases; `assertMulti` in a multi-mode process) and `extraRows(ctx)`; see `runCustomHooks` in `suite.mjs`.

### `rollback.mjs` — rollback rehearsal (U8)

`node scripts/upgrade-harness/rollback.mjs --uri <test uri> [--ref origin/main] [--mode single|multi]`: checks the previous release out into a temporary detached worktree (outside the repository, removed afterwards), links this checkout's `server/node_modules` when the server lock files pin the same packages (else `npm ci`), boots `server/src/server.js` against the already upgraded test database with throwaway secrets on an ephemeral port, waits for `/api/health`, keeps it running a few seconds, and stops it.

### `sanitise.mjs`

Copies a local `*test*` source database into a sanitised archive while preserving `_id`, `tenantId`, timestamps, monetary amounts, statuses, and index definitions:

- **Users & staff:** deterministic per-run HMAC-faked `username`, `email` (`@sanitised.example.com`), `phone` (`redacted-phone-*`), names, birth dates, device IDs, OAuth IDs, and EVM wallet addresses (`0x0000cafe...`, preserving uniqueness); passwords replaced with `FIXED_TEST_PASSWORD_HASH` (`TestUpgrade!Pass2026`); 2FA secrets/backup codes, verification/reset tokens removed; IP fields nulled.
- **KYC & session/token collections:** documents removed (`kycdocuments`, `sessions`, `refreshtokens`, etc.) while keeping index definitions.
- **Settings, operators & integrations:** PSP, provider, webhook, KMS, and API keys/secrets stripped.
- **Chat, tickets & logs:** message text redacted, IPs nulled, wallet/tx hashes deterministically replaced.
- **Unknown collections:** structure preserved, secret-looking strings dropped, stray PII/IPs scrubbed.

```bash
node scripts/upgrade-harness/sanitise.mjs \
  "mongodb://127.0.0.1:27017/vip90_raw_import_test" \
  "$UPGRADE_FIXTURES_DIR/l2-sanitised.archive.gz"
```

### `scan.mjs`

Audits an archive or local `*test*` database URI and exits `1` if it detects e-mails outside `example.com`/`.test`, phone numbers, bcrypt/argon2 hashes other than `FIXED_TEST_PASSWORD_HASH`, JWTs, private keys (`0x` + 64 hex or PEM), API-key-like strings, IPv4/IPv6 addresses, non-empty `kycdocuments`, or AWS KMS ARNs:

```bash
node scripts/upgrade-harness/scan.mjs "$UPGRADE_FIXTURES_DIR/l2-sanitised.archive.gz"
```

## Fixtures

### L1 — `fixtures/legacyBet2026_10.mjs` (committed, synthetic)

Code-generated pre-tenancy (`2026-10`) install shape safe for public git:
- No `tenants`, `domains`, `staffaccounts`, `roleassignments`, or `migrations` collections.
- Legacy `roles` with global `name_1` unique index and unscoped role documents (`super_admin`, `admin`, `finance`, `support`, `casino_manager`, `content_manager`).
- Legacy `users` (super admin, support admin, active players, and `isSeed: true` demo accounts) with legacy global unique indexes and no `tenantId`.
- Legacy `settings` (both platform-bound and tenant-bound keys) with global `key_1` unique index and no `scope` or `tenantId`.
- Legacy `brands`, `events`, `transactions`, `transactions_dedupe_archive`, `bets`, `casinorounds` (including in-house rounds), `inhouseplaysessions`, and `inhousecallbackreceipts` without `tenantId`.

### L2 — Sanitised Production Snapshot (external, never in git)

Approved by the owner (2026-11-28): taken read-only, sanitised and scanned, stored only under `$UPGRADE_FIXTURES_DIR` as `L2-<source>-<date>.archive` outside every repository. A core 1.5.x single-mode install: the tenancy migrations 0001–0008 are already recorded, so the single-mode upgrade applies only what is new and the multi-mode switch carries the weight. Every account's password is `FIXED_TEST_PASSWORD`.

A product module's own legacy snapshot is a synthetic fixture kept in that module and run with `--fixture` (snapshots of a real database need the owner's separate approval).
