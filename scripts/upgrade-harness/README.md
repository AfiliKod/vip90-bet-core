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
- `--json` — output JSON report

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

### L2 — Sanitised Production Snapshot (external placeholder, NOT present)

> **Status: Placeholder — requires explicit separate approval from the repository owner.**
>
> Do **not** pull, request, or copy production data without written owner sign-off. Once approved, restore the raw backup only onto an isolated offline loopback `*test*` database, run `sanitise.mjs` + `scan.mjs`, store the verified archive exclusively under `$UPGRADE_FIXTURES_DIR/l2-prod-sanitised.archive.gz` outside git, and never commit snapshot files to the repository.
