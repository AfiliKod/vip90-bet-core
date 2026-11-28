# Per-tenant User Identity Uniqueness Implementation Plan

> **For agentic workers:** Execute this plan task-by-task in the current session. Do not commit; the owner will commit.

**Goal:** Apply owner decision D3: seven User identity fields are unique per tenant in multi mode, with single-mode behavior preserved.

**Architecture:** Keep the existing tenant model plugin and registered compound indexes. Define global identity unique indexes only in single mode. Migration 0010 preflights duplicates, builds and verifies replacement indexes, then drops only global single-field identity unique indexes discovered by name.

**Tech Stack:** JavaScript ES modules, Mongoose, MongoDB, node:test.

**Spec:** Task T2.1 supplied by the owner; multi-tenant design in `docs/superpowers/specs/2026-11-09-multi-tenant-design.md`.

## Global Constraints

- Preserve all unrelated indexes, non-unique indexes, and single-mode identity uniqueness.
- Single mode defers the migration without recording it; a later multi-mode run applies it.
- No autoIndex changes, syncIndexes, or ensureIndexes. No commits.
- Public fixtures use example.com subdomains and synthetic identities.

## Review Focus

- Incorrect existing compound definitions must fail before any global index drops.
- Optional null/missing identities may repeat; populated identities must be unique within a tenant.
- Custom legacy index names must be discovered without touching unrelated indexes.
- Compound duplicate-key races must retain existing API error codes.
- A fresh multi-mode model must not recreate global unique indexes on startup.

### Task 1: Schema and migration

- [x] Add fresh-model single/multi schema assertions and real MongoDB migration tests (twice, deferral, duplicate refusal, incompatible replacement, custom names, unrelated index preservation).
- [x] Change `server/src/models/User.js` and add `server/migrations/0010_tenancy_user_unique_per_tenant.js`.
- [x] Run focused node:test checks using the isolated MongoDB instance.

### Task 2: Identity flows

- [x] Audit all User identity lookups, including provider retries, referrals, email tokens, raw collection access and platform contexts; record their scope.
- [x] Normalize compound duplicate-key errors to the existing registration, admin creation and email change codes.
- [x] Test two tenants sharing identities through real controllers/services; verify password reset, email verification, Google, Telegram, wallet and phone isolation.

### Task 3: Upgrade, documentation and verification

- [x] Replace U3 todo with passing migration and cross-tenant assertions; update deferred migration expectations.
- [x] Update English current-state product docs and Turkish unreleased breaking-change entry.
- [x] Run full `npm test`, upgrade suite, leak scan, changelog check and tenancy lint; inspect every removed model line.
- [x] Purge the isolated test MongoDB and report counts plus the identity audit. Leave changes uncommitted.

## Identity lookup audit

Multi mode always enforces the tenant model plugin. `resolveTenantHost` runs tenant routes inside `runWithTenant`; staff selecting a tenant also enters that tenant context. `User` is compiled through `defineTenantModel`. Its query wrapper captures the context at query creation, and its pre-hook adds/checks `tenantId` for `findOne`, `find`, `exists` (findOne), count and update operations. Session attachment and retry queries retain that context. Missing context fails closed. These paths have no raw User collection access, platform bypass or identity aggregation.

| Source / lookup | Scope in multi mode |
| --- | --- |
| `controllers/auth.js` / `register`: username-or-email duplicate check; username referral lookup | Ambient tenant plugin, including the new account write |
| `controllers/auth.js` / `login`: username account lookup and username lockout attribution | Ambient tenant plugin; LoginAttempt is also tenant-scoped. Existing login is username-based; no email-login path was added |
| `controllers/auth.js` / `resendVerification`: email; `verifyEmail`: hashed verification token and expiry | Ambient tenant plugin |
| `controllers/auth.js` / `forgotPassword`: email; `resetPassword`: hashed reset token and expiry | Ambient tenant plugin |
| `controllers/admin.js` / `createUser`: username-or-email duplicate check; username referral lookup | Explicit `tenantFilter(req, ...)` plus ambient plugin; new writes stamped by plugin |
| `controllers/users.js` / `updateEmail`: email excluding current user | Ambient tenant plugin |
| `services/userPhone.js` / `resolveUniquePhone`: normalized phone, optional excluded user | Ambient tenant plugin; compound keyPattern retains phone error mapping |
| `services/socialAuth.js` / `findOrCreateGoogleUser`: googleId, email auto-link and googleId concurrent-winner lookup | Ambient tenant plugin, including session queries and bounded provider retries |
| `services/socialAuth.js` / `findOrCreateTelegramUser`: telegramId and telegramId concurrent-winner lookup | Ambient tenant plugin |
| `services/socialAuth.js` / `linkGoogleAccount`: googleId already linked; `linkTelegramAccount`: telegramId already linked | Ambient tenant plugin; callback OAuth state is also bound to the originating tenant |
| `services/providerUsername.js` / `createProviderUser`: candidate username availability | Ambient tenant plugin; duplicate keyPattern checks still match username/email/provider fields in compound keys |
| `services/web3Auth.js` / `authenticateWithWallet`: walletAddress account and concurrent-winner lookups | Ambient tenant plugin, including session/retry queries |
| `services/web3Auth.js` / `linkWalletToUser`: walletAddress already linked | Ambient tenant plugin |
| `services/web3Auth.js` / `getUserByWallet`, `isWalletLinked`: walletAddress | Ambient tenant plugin |
| `services/casinoPromo/grants.js` / `startBonusCall`: palaceUserCode, then username fallback | Ambient tenant plugin |
| `middleware/inhouseSessionLimit.js` / default `findPlayer`, and `app.js` / injected round-limit `findUser`: external player id or username | Ambient tenant plugin; no platform bypass, including callback queries |
| `controllers/admin.js` / `getUsers`: username/email search; provider user list/sweep/count: populated palaceUserCode | Request filter plus ambient plugin (search), ambient plugin (provider lists/counts) |
| `services/agent.js` / `getAllAgents`: username/email search for matched User ids | Ambient tenant plugin |
| `services/responsibleGaming.js` / `getRestrictedPlayers`: username/email search with restriction filters | Ambient tenant plugin |
| `services/systemMail.js` / `resolveAudience`: email availability and synthetic-address suppression | Explicit tenant filter where supplied plus ambient tenant plugin; scheduled tenant work uses the tenant job wrapper |
| `services/smsTemplate.js` / `resolveRecipients`: populated phone | Explicit tenant filter where supplied plus ambient tenant plugin; scheduled tenant work uses the tenant job wrapper |
| `services/bot.js` / `createBot`: username-or-email duplicate check | Ambient tenant plugin; multi-mode demo routes/jobs are disabled by existing demo gates |
| `demo/seedCore.js` / injected `userModel`: username upsert and demo-player lookup | Existing demo-only factory; actual User model queries remain subject to the plugin, with no platform bypass |

`validators/auth.js`, `validators/admin.js` and `validators/users.js` validate syntax and reserved prefixes; they contain no database uniqueness lookups. Player id/token lookups and identity projections/populates also remain subject to the User plugin. Platform `StaffAccount` email/username lookups stay global by the separate staff identity contract. Platform maintenance (`staffMigration`, backfill, daily statistics, cleanup) does not resolve a player by these seven reusable identities. The new migration intentionally uses raw collection aggregation/index APIs inside `runAsPlatform('user-identity-unique-migration', ...)` to inspect all tenants, grouping by both tenantId and identity; it does not serve an authentication or account lookup.

Multi-mode identity queries use the registered tenant-prefix compounds; no replacement global non-unique identity indexes are needed. The existing non-unique palaceUserCode index is preserved. Reviewing every removed model line confirms that only the six global identity unique declarations became conditional; all other schema/index declarations and tenant compounds are unchanged.

## Continuation diagnosis

The second U3 test reconnected the User model compiled in single mode for U1. Mongoose clears model initialization on disconnect and rebuilds that schema's indexes on reconnect, recreating the global uniques after 0010 was already recorded. The regression now restarts in a fresh process with `TENANCY_MODE=multi` before model import, reruns the recorded migrations, and checks cross-tenant identity reuse and same-tenant rejection through the User model. This also verifies that multi-mode startup cannot recreate the removed indexes. The separate isolated-endpoint upgrade-harness bug remains outside this change; upgrade tests run on the default endpoint without `TEST_MONGO_URI`.

## Files changed (14)

| Files | Purpose |
| --- | --- |
| `server/src/models/User.js` | Declare the six historical global identity uniques only in single mode |
| `server/migrations/0010_tenancy_user_unique_per_tenant.js` | Preflight all seven identities, verify/build tenant replacements, then drop only legacy identity uniques |
| `server/src/services/userIdentityError.js` | Preserve registration duplicate error codes for compound indexes |
| `server/src/controllers/auth.js`, `server/src/controllers/admin.js` | Apply the duplicate error mapper |
| `server/src/controllers/users.js` | Preserve EMAIL_TAKEN for compound email write races |
| `server/test/tenantUserIdentity.test.js` | Twelve identity flow and tenant isolation regressions |
| `server/test/tenantUserUniqueMigration.test.js` | Fourteen schema and migration regressions |
| `server/test/tenantUserUniqueSingle.test.js` | Single-mode global uniqueness regression |
| `server/test/upgrade/legacyUpgrade.test.js` | Deferred/applied migration expectations and real multi-mode restart regression |
| `scripts/upgrade-harness/assertions/defaultAssertions.mjs` | Assert mode-specific migration state and removal of global User identity uniques |
| `CHANGELOG.md` | Turkish unreleased breaking-change and migration instructions |
| `docs/product/02-yapilandirma.md` | English current-state uniqueness and upgrade instructions |
| `docs/superpowers/plans/2026-11-28-t21-tenant-uniqueness.md` | Implementation checklist, identity lookup audit and verification record |

## Verification record

- Final focused run on the isolated replica set: **27 tests, 27 passed, 0 failed, 0 skipped, 0 TODO** (12 identity flows, 14 schema/migration checks, 1 single-mode regression).
- Final `server/test/upgrade/*.test.js` run on the default endpoint with `TEST_MONGO_URI` unset and no local endpoint file: **12 tests, 12 passed, 0 failed, 0 skipped, 0 TODO**, 3 suites. U1, U6b, U6 and both U3 checks pass. The separate isolated-endpoint harness fix was not pulled into this worktree.
- Full `npm test` on the isolated replica set: **2,855 tests, 2,849 passed, 0 failed, 6 skipped, 0 TODO**, 628 suites. This run includes the final explicit platform-context migration. Existing skips: one missing client build artifact, two Shasta network cases and three absent private add-ons.
- `node scripts/leak-scan.mjs`: clean. `npm run lint:tenancy`: 0 violations. `git diff --check`: clean.
- `node scripts/check-changelog.mjs`: passes for committed revisions. Its exported evaluator also checks the full current working tree, including new files, and returns `entry-added` for the Turkish unreleased entry.
- `sh scripts/test-env.sh down --purge`: completed; the isolated replica set and runtime state were removed.
