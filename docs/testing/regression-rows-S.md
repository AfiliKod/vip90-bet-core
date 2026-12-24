# Custodial single-operator regression rows S (T10.1)

The new suite is `server/test/regression/singleOperatorCustodial.test.js`.
It deletes `TENANCY_MODE` before dynamically importing models, asserts that it
remains unset before every test, and checks that the effective mode is `single`.
It uses the existing guarded MongoDB preload and the small player/controller
fixture pattern from `promotionWelcomeDeposit.test.js`. No existing test
expectations or production implementations are changed.

Money tests exercise real controllers, models, MongoDB transactions and ledger
writes. Existing HTTP tests below cover the corresponding route gates. Private
provider and settlement implementations are neither copied nor mocked.

## Coverage

Paths in the existing-coverage column are relative to `server/test/`. New test
names are inside the row's `describe` in the new suite.

| Row | New test name; existing coverage reused | Concrete assertions |
| --- | --- | --- |
| S1 | Root `npm test`; all existing suites, unchanged expectations | Full CORE node:test run, including the new regression directory. See execution results below. |
| S2 | `0010 defers with mode unset and preserves all six named global unique indexes`; existing `tenantUserUniqueSingle.test.js` → `S2: unset mode retains all six legacy unique definitions and rejects duplicate email across tenantIds` | Migration 0010 returns `{ deferred: true }`; index definitions before/after are identical. `username_1`, `email_1`, `walletAddress_1`, `phone_1`, `googleId_1`, `telegramId_1` each have the exact single-field key and `unique: true`. Existing coverage rejects duplicate email across tenant IDs with E11000. |
| S4.deposit | `credits 125.50 to a 100 balance and writes exactly one completed deposit`; existing `security/v4-demo-deposit.test.js` → `V4 POST /api/transactions/deposit (HTTP)`; `rgConcurrency.test.js` → `Limitler (sıralı)` / `Eşzamanlılık` | Balance 100 → 225.50; exactly one completed `deposit`, +125.50, before/after 100/225.50, TRY, main wallet, player source, bank-transfer method. Existing tests retain the demo flag and responsible-gaming/concurrency gates. |
| S4.withdraw | `withdraws 40.25 from 200 and rejects an overdraft without another row`; existing `rgConcurrency.test.js` → `20 eşzamanlı çekim (bakiye 10 çekime yeter): tam 10 başarılı, bakiye 0, defter tutarlı`; `crypto-withdrawRequestSingleRecord.test.js` → `bekleyen çekim: tek crypto_withdraw kaydı, metadata dolu` | Balance 200 → 159.75; exactly one completed `withdraw`, −40.25, before/after 200/159.75. A subsequent 200 withdrawal returns 400 `INSUFFICIENT_BALANCE`, preserving balance and row count. Existing coverage covers HTTP concurrency and the separate crypto withdrawal's pending row/metadata. |
| S4.bonus | `matches a real completed 300 deposit once, with a linked bonus row and 3000 wagering`; existing `promotionWelcomeDeposit.test.js` → `welcome bonus claim` | Real deposit controller credits 300; welcome claim credits another 300, leaving 600. Exactly two completed ledger rows with before/after 0/300 and 300/600; bonus links the deposit; one claim and one wagering row, bonus 300 / wagering required 3000. Existing tests prove no-deposit rejection, pending/failed-deposit rejection, first-deposit selection, match percentage and cap. |
| S4.inhouse | `callback debit 25 then settlement credit 50 leaves 125 and two ledger rows` — **TODO: private callback unavailable** | Preserved expectation: HTTP callback debit 25 from 100, then settlement credit 50, balance 125; exactly two completed main-wallet TRY rows, `casino_bet` −25 (100/75) and `casino_win` +50 (75/125). Current CORE responds 503 `MODULE_NOT_INSTALLED` at the first callback; later balance/ledger assertions cannot execute. Private callback signing and end-to-end behavior still require the add-on repository. |
| S4.sportsbook | `places a 20 single at odds 2, leaving 80 and one linked bet transaction`; `settles the winning single once, leaving 120 and one 40 win row` — **settlement TODO: private engine unavailable**; existing `rgConcurrency.test.js` and `bet-activity.test.js` | Placement passes: one pending bet, potential win 40, balance 80, one completed `bet` −20 row (100/80) linked to the bet. Settlement expectation: won bet, balance 120, one additional completed `win` +40 row (80/120), repeat settlement rejected without another credit. Current settlement controller responds 503 `MODULE_NOT_INSTALLED`, so the payout expectations remain unverified. Existing activity tests assert placed/settled activity rows, not actual payout. |
| S5.siteName | `uses the install host for the default placeholder and the configured name after an admin write`; `keeps a pre-boot configured siteName after the default tenant is bound` — **second test TODO**; existing `brandingSiteNameFallback.test.js` | Placeholder default tenant resolves to `single.example.test`; a post-boot admin write resolves to `Single Test Brand`. Pre-boot configured `Existing Test Brand` is expected to survive default-tenant binding; currently it resolves to the install hostname instead. Existing coverage supplies tenant-name, manifest and branding API fallback cases. |
| S5.urls | `keeps the first CLIENT_URL for site origin and generated links even with a verified primary Domain`; existing `tenantBaseUrl.test.js` → `single mode: always the first CLIENT_URL origin, even when Domain rows exist (parity)`; `operatorOneConfig.test.js` | Base URL and origin stay `https://single.example.test` despite verified primary domain `marketing.example.test` and a second CLIENT_URL entry. Verification link is `https://single.example.test/verify-email?token=test-token`. Existing provider configuration tests retain exact callback/API URLs and override precedence. |
| S5.socketRooms | `keeps legacy admin, global clients, chat and live broadcast rooms before default-tenant boot`; `keeps the legacy admin/clients/chat room after default-tenant boot` (three tests); `keeps the legacy live broadcast room after default-tenant boot` — **four post-boot TODOs**; existing `adminSocketSingleMode.test.js` → `without a default tenant an admin with admin:activity:read joins the admin room` | Before boot: `role:admin`, global clients (`null`), `room:support`; subscribed live stream emits `game:update` with `{ multiplier: 2 }` to `/live` room `game:crash`. After boot, the same legacy names are expected but all four become tenant-prefixed. Existing socket integration covers actual authorized delivery before default-tenant boot. |
| S5.settingScopes | `updates one legacy row per key through both settings writers and retains key_1 unique`; `keeps settings written before default-tenant boot readable after boot` — **second test TODO**; existing `settings.test.js` → `kaynak önceliği` / `cache`; `integrationSettingsStore.test.js` | A raw legacy setting remains readable, both writers update the same row, final value is `secret-store-write`, row count is one, and `key_1` retains `{ key: 1 }` / `unique: true`. A pre-boot writer-created tenant-scoped row with null tenantId is expected to remain readable after default-tenant binding; currently the result becomes `{}`. Existing tests retain DB/env precedence, cache invalidation and secret handling expectations. |

## Findings retained as executable TODOs

1. **Branding visibility:** a setting written by `setBrandingField` before default
   tenant binding has `scope: tenant, tenantId: null`. Binding the default tenant
   excludes that row from `mongoLoad`, so the configured site name disappears.
2. **Setting visibility:** the same transition hides a setting created through
   `saveScopedSetting`. This differs from truly legacy rows with no scope, whose
   read/write compatibility test passes. These tests isolate the binding
   transition; they do not run the entire startup migration sequence.
3. **Socket compatibility:** with a default tenant bound, admin, clients, chat
   and live broadcast rooms become `t:<defaultTenantId>:admin`,
   `t:<defaultTenantId>:clients`, `t:<defaultTenantId>:chat:support` and
   `t:<defaultTenantId>:live:crash`. Four TODOs preserve the requested legacy
   names. Existing `tenantKeys.test.js` explicitly expects the prefixed names;
   those existing expectations are unchanged.
4. **Private flow coverage gaps:** this public checkout contains neither the
   in-house wallet callback adapter nor the sportsbook settlement engine. Two
   TODOs preserve the required balance/ledger expectations and currently fail
   at the observed 503 responses. These are unavailable coverage, not evidence
   that an installed private add-on regressed. Placement itself passes.

TODO tests still execute and fail their original assertions; they are not skips
or substituted passing assertions. Passing the runner does not establish parity
for these eight cases.

## Reproduction

From the repository root, with dependencies installed:

```sh
ulimit -n 65536
sh scripts/test-env.sh up
. ./.test-mongo/env
unset TENANCY_MODE
node --test --experimental-test-module-mocks \
  --import ./server/test/helpers/await-model-indexes.mjs \
  server/test/regression/*.test.js
npm test
node scripts/leak-scan.mjs
sh scripts/test-env.sh down
```

The preload validates every database URI, redirects legacy local test endpoints
to the checkout's private mongod, and isolates database names. No guard is
bypassed. The root `npm test` glob and the legacy runner's regression section
both discover the new folder; S1 is verified with the root runner only.
A fresh mongod should inherit the raised file limit when started; raising it
in the test shell cannot change an already-running mongod's limits.

## Execution results

- New regression suite: **17 tests, 10 suites; 9 passed, 0 failed, 8 TODO,
  0 skipped, 0 cancelled** (exit code 0).
- Full root `npm test` (S1): **2909 tests, 641 suites; 2895 passed, 0 failed,
  6 skipped, 8 TODO, 0 cancelled** (exit code 0). The 6 skips are
  pre-existing network-dependent tests outside this suite; the 8 TODOs are the
  findings above.
- `node scripts/leak-scan.mjs`: clean.
- An earlier full-suite attempt lost its test database when the reused mongod
  exhausted its inherited 4,096-file soft limit. The owned instance was recovered
  and stopped through `test-env.sh`, its disposable data was purged through the
  same script, and a fresh instance was started with a 65,536-file limit before
  the runs above.
