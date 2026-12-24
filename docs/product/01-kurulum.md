# Installation

## Central Multi-Operator Installation

The setup wizard in this document is for single-operator installations. For a new central installation, use an empty MongoDB replica set; do not move existing single-operator demo data into multi mode. Set `TENANCY_MODE=multi` and the required environment values, create the first Platform Owner with `node scripts/platform-bootstrap.mjs --owner-email owner@example.com --password-stdin`, then provision the first operator from the platform console. Full sequence: [12 — Multi-Operator Installation](12-cok-operator.md#new-central-installation-from-an-empty-database).

There are two ways: **Docker with a single command** (recommended, fast) and **manual installation** (for those who don't want to use Docker). Both lead to the same result: a working VIP90.bet **core platform** (accounts, wallet, bonuses, KYC, risk, admin panel) + a setup wizard that runs from the browser.
## Choosing Single or Multi Operator

The default path is a single-operator installation with `TENANCY_MODE=single`; existing installations need no additional steps and use the `/install` wizard.

To operate multiple independent operators from one central installation, use `TENANCY_MODE=multi` on a **new, clean** installation. In this mode `/install` is disabled: set `TENANCY_ENFORCEMENT=enforce`, every `DEMO_*` value to `false`, `JWT_STAFF_SECRET`, `OPERATOR_SECRET_ENCRYPTION_KEY`, `PLATFORM_HOST`, `SCOPE_GATE_ENV`, and `AUDIT_RETENTION_DAYS` to at least 1825 days. After migrations, create the first Platform Owner with:

```bash
node scripts/platform-bootstrap.mjs --owner-email owner@example.com --password-stdin
```

2FA setup is mandatory at first login. Provision later operators through `/console` on the platform host; they cannot receive player traffic until domain TXT verification and TLS are complete. Follow [12 — Multi-Operator Installation](12-cok-operator.md) for the detailed path.


The separately sold add-ons (**In-house Games**, **Sports Betting**, **Casino Content**) are installed on top of this core — see [Add-on modules](#add-on-modules-in-house-games-sports-betting-casino-content) at the end of this document. The core opens and works without them.

## Requirements

- Node.js 22 (manual installation; the Docker image uses `node:22-slim`; the repository has no `engines` field, so older versions are not enforced but also not tested) **or** Docker + Docker Compose (Docker path)
- MongoDB 7 (on your own server or a managed service like MongoDB Atlas) — in the Docker path, Compose provides this itself, no separate installation needed. **It must run as a replica set** (a single-node replica set is enough; Atlas already is one): bet settlement, bank/crypto approvals and agent transfers use multi-document transactions, which a standalone `mongod` rejects. Compose starts `mongo:7` with `--replSet rs0` and initiates it automatically.
- A VPS or server — **shared hosting is not sufficient**. Live betting streams, WebSocket connections, and MongoDB working together will run out of memory below 4 GB. Minimum recommended: 4 vCPU / 8 GB RAM.

## Path 1: Docker installation (recommended)

The repository root includes `docker-compose.yml`, `Dockerfile`, `deploy/Caddyfile`, and `.env.docker.example`. Three services run:

| Service | What it does | Exposed port |
|---|---|---|
| `mongo` | Database (image: `mongo:7`) | None — only within the compose network |
| `app` | Node/Express API + compiled client (uses the `Dockerfile` in this repo, `target: production`) | None — only within the compose network |
| `caddy` | Reverse proxy, automatic HTTPS (`caddy:2-alpine`) | 80, 443 |

Traffic flow: internet → Caddy (80/443) → `app:3001` → `mongo`. Mongo and app do not expose any ports; only Caddy is published.

**Compose contains only these three services.** The in-house games front end (`game-host`) is a separate application and is **not** part of `docker-compose.yml`; sports odds come from the hosted odds feed (no local service) — see [Add-on modules](#add-on-modules-in-house-games-sports-betting-casino-content). Shortcuts: `npm run docker:up` (= `docker compose up -d --build`), `npm run docker:down`, `npm run docker:test` (runs the test suite in a container).

### Steps

```bash
cp .env.docker.example .env
```

Open the `.env` file and fill it in:

- `DOMAIN` — your real domain where Caddy will obtain a certificate (Let's Encrypt, automatic). If left empty/default, `localhost` is used and Caddy serves an internal self-signed certificate, so the stack works for local testing without a real domain (`deploy/Caddyfile`).
- `JWT_SECRET`, `JWT_REFRESH_SECRET` — generate with `openssl rand -base64 64`.
- `CLIENT_URL` — the public address accessible from the browser (`https://DOMAIN`).
- SMTP and the optional sections — fill in if you will use them, otherwise leave empty. SMTP can also be entered later from the panel (Settings → Modules → Email Gateway, stored encrypted; see [02 — Configuration](02-yapilandirma.md)).
- `.env.docker.example` only covers the core variables. The add-on variables (`GAME_HOST_*`, `PROVIDER_SESSION_SECRET`, `INHOUSE_PROVIDER_*`, `OPERATOR_SECRET_ENCRYPTION_KEY`, `ODDS_PROVIDER_*`) are listed in `server/.env.example` — copy the ones you need into `.env` when installing an add-on. Variables for Slikair, crypto (`CRYPTO_SEED_PHRASE`, `HOT_WALLET_PRIVATE_KEY`) and others are also only in `server/.env.example` / [02 — Configuration](02-yapilandirma.md).

> **Do NOT write `MONGODB_URI` in this file** — `docker-compose.yml` automatically routes it to the `mongo` service within compose (`mongodb://mongo:27017/betzone?replicaSet=rs0`); any value you write in `.env` will be overridden in the app container.

```bash
docker compose up -d
```

On first startup, the `app` image is built (including client build + server dependencies + Playwright Chromium installation — may take a few minutes), `app` starts after `mongo` passes its health check. The image contains `server/src`, the compiled client, the installer, and `docs/product/` + `CHANGELOG.md` (the support chatbot reads those at runtime, see [02 — Configuration § AI support assistant](02-yapilandirma.md); the rest of `docs/` is not copied).

### Setup wizard

While the containers are running, open `https://DOMAIN/install` (or `https://localhost/install` for testing) in a browser. The wizard:

1. Checks database connectivity and "already installed" status via `/install/api/status` (`needsInstall: false` once an admin exists).
2. Asks for site name, currency (USD/EUR), the first admin username (3-30 characters) / email / password (min 8 characters), the install type (Docker, or non-Docker with your own MongoDB URI — a replica set), and whether the Crypto Payment and KYC modules should start **enabled** (Crypto: disabled by default; KYC: enabled by default, so player withdrawals require an approved KYC from day one).
3. On submission, creates the first `admin` role user (the password is hashed with bcrypt via the real `User` model's pre-save hook) with its e-mail already marked verified — SMTP is usually not configured yet, and an unverified account cannot log in — and writes the site name (`branding.siteName`; `site.name` is also written, health checks use it as a "seeded" marker), currency (`currency.code`), `setup.completed` and any selected modules (`module.<id>.enabled`) to the `Setting` collection — the same keys the admin panel edits. Unselected modules get no record (no record = disabled).
4. Generates a copyable `.env` output on screen (including random JWT keys; `MONGODB_URI` is the compose URI `mongodb://mongo:27017/betzone?replicaSet=rs0` for Docker, or your own URI otherwise) — for a manual installation you are asked to save this to `server/.env` on the server and restart the application. On the Docker path the values are already in the root `.env`, nothing to save.

Source: `installer/core.js`, `installer/page.js`, `server/src/routes/install.js` (mounted under `/install` in `app.js`).

5. **Switch on the modules you use.** Every module except Slikair and KYC starts disabled unless you ticked it in the wizard (KYC is ticked by default): log in as the admin you just created and enable *Crypto Payment Gateway*, *KYC Identity Verification* and any installed add-on under **Settings → Modules** (`/admin/platform?tab=modules`); until then the matching routes answer `503 MODULE_DISABLED` (see [03 — Module System](03-modul-sistemi.md)).
6. **GeoIP attribution (if `GEOIP_DB_PATH` uses DB-IP).** When using DB-IP's IP to Country Lite database (CC BY 4.0, downloaded via `scripts/geoip-update.mjs`), verify that **"IP geolocation by DB-IP"** (linking to https://db-ip.com) appears in the site footer and legal pages. CORE's client displays it automatically whenever a DB-IP country database is loaded (`GET /api/branding` → `geoipAttribution: true`); custom front ends must include the attribution themselves.

> **Important:** The wizard only runs when **no admin user exists yet**. If an admin already exists, `GET /install` answers `404` (the form is not shown; `/install/api/status` still answers and reports `needsInstall: false`) and `POST /install/api/run` answers `409 ALREADY_INSTALLED` — to run it again, you must first remove the existing admin record.

## Path 2: Manual installation (without Docker)

### 1. Install dependencies

```bash
npm run install:all
```

The script is `npm i && npm i --prefix server && npm i --prefix client` followed by the `game-host` install routed through `scripts/optional-run.mjs`: that directory is a symlink into the In-house Games submodule (`server/src/premium/...`), and when the add-on is not installed the step prints a warning and is skipped (exit 0) instead of failing. `npm run dev` / `dev:games` / `build:game-host` skip missing add-ons the same way. The three core commands are:

```bash
npm i && npm i --prefix server && npm i --prefix client
```

### 2. Set environment variables

Copy `server/.env.example` to `server/.env` and fill in your own values. See [02 — Configuration](02-yapilandirma.md) for what each variable does. At a minimum, the following are **required** — the server won't start without them:

- `MONGODB_URI`
- `JWT_SECRET`, `JWT_REFRESH_SECRET` (random, at least 64 characters — you can generate with `openssl rand -base64 64`; `healthcheck.js` fails below 32 characters)
- `CLIENT_URL` (your own domain)

If you use a local/self-managed MongoDB, start it as a replica set and append `?replicaSet=<name>` to `MONGODB_URI` (see Requirements).

### 3. Build and start

```bash
npm run build   # installs client dependencies + compiles the client
npm start       # runs the build again + starts server/src/server.js
```

`npm start` is actually `npm run build && node server/src/server.js` — so you don't need to run `npm run build` separately; `npm start` builds and starts in one step.

In production, running with a process manager (systemd, pm2) ensures the application comes back up if the server restarts. This repo does not include a systemd example — you need to set it up for your own server environment.

### 4. Open the setup wizard

Go to `http://your-server-address:3001/install` (or `CLIENT_URL`) and follow the "Setup wizard" steps from the Docker path — the mechanism is identical, not Docker-specific. (The server needs a reachable MongoDB and `JWT_SECRET` to be useful; the wizard itself only needs the database.)

### 5. Verify with tests

```bash
npm test
```

This runs the unit tests under `server/test/*.test.js`, `client/src/i18n/*.test.js`, `client/src/pages/admin/*.test.js`, `client/src/pages/admin/dashboard/*.test.js`, `client/src/utils/*.test.js`, `shared/*.test.js` and `client/scripts/__tests__/*.test.mjs`. Most server tests connect to a MongoDB at `localhost:27017` and create their own test databases (`betzone_test_*`, plus `vip90-risk-test` for the risk tests), so a local MongoDB (replica set) must be running. Tests that call real external services are kept out of this run: `npm run test:network` runs them separately (today only the Slikair sandbox, which needs sandbox credentials and quota). All others should pass — if they don't, one of the setup steps is incomplete/wrong; do not go to production without passing tests. (Playwright end-to-end tests are also available with `npm run test:e2e`, Chromium must be installed first with `npm run test:e2e:install`.)

#### Isolated MongoDB for parallel worktrees

With `mongod` and `mongosh` installed, run from the checkout root:

```sh
sh scripts/test-env.sh up
. ./.test-mongo/env
npm test
sh scripts/test-env.sh status
sh scripts/test-env.sh uri
sh scripts/test-env.sh down --purge
unset TEST_MONGO_URI
```

Each checkout gets a stable port in `27100–27199`, a single-node replica set
`rs-test-<port>`, and data/logs under ignored `.test-mongo/`. Set `TEST_MONGO_PORT`
on the first `up` to resolve a port collision; subsequent commands remember it.
`up` is idempotent; `down` preserves data, while `down --purge` removes it.
The preload also discovers `.test-mongo/env` automatically without sourcing it.
It redirects the existing local `27017` test URIs, keeps their database names and
checkout suffixes, and cleans suffixed databases on exit. Child Node probes inherit
the preload. For the original local `27017` / `rs0` setup, run `down`, unset
`TEST_MONGO_URI`, and run `npm test` as before. CI needs no changes.

Before connecting, the preload rejects production mode, non-loopback hosts,
unapproved ports/replica sets, non-test database names, and URIs matching
`MONGODB_URI` or `MONGO_URI` in `server/.env`. Only an explicit
`CI` + `TEST_MONGO_CI_HOST` permits that exact CI service hostname (port rules
still apply). Restore tools can import `assertTestDatabaseUri` and
`readTestDatabaseEnvironment` from `scripts/lib/testDbGuard.mjs` and call
`assertTestDatabaseUri(uri, readTestDatabaseEnvironment())` before restoring.

## Running in development mode

If you want to run with live reload instead of a production build:

```bash
npm run dev
```

This starts the client (Vite, `localhost:5173`) and the server (`localhost:3001`) simultaneously (using `concurrently`). `npm run dev:games` additionally starts `game-host` (in-house games front end, `localhost:5174`).

## Post-installation verification

### Health check

```bash
node server/scripts/healthcheck.js
```

Reports: MongoDB connection, whether required env variables are defined/adequate length (`MONGODB_URI`, `CLIENT_URL`; `JWT_SECRET`/`JWT_REFRESH_SECRET` at least 32 characters), whether optional services (casino content via `PALACE_API_TOKEN` or the panel credentials, SMTP via `SMTP_HOST`) are configured, pending migration count, and whether site settings are seeded (`site.name`). The env value is checked first; when it is empty and the database is connected, the SMTP and Igames checks also accept credentials saved from the admin panel. Exit code 0 means healthy (also returns 0 if only warnings), returns 1 on failure — can be used with CI or monitoring tools. The Docker image's own `HEALTHCHECK` directive checks `GET /api/health` every 30 seconds (`Dockerfile`).

Source: `server/scripts/healthcheck.js`, `server/src/health/checks.js`.

### Migrations

```bash
node server/scripts/migrate.js              # applies all pending
node server/scripts/migrate.js --to 0.3.0   # up to a specific version
node server/scripts/migrate.js --list       # applies nothing: lists every migration as applied / pending / deferred
```

These are idempotent — re-running is safe, already applied migrations are skipped. `healthcheck.js` shows pending migrations as warnings.

`--list` (add `--json` for a machine-readable report) shows what the next run would do: `applied` (recorded), `pending` (the next run applies it), `deferred` with the reason (it cannot run on this install now, for example a multi-mode-only migration in single mode; it stays pending and applies once it can), `unknown` (a recorded name no installed migration carries, e.g. a removed product module). A migration whose precondition an earlier migration of the same run establishes (it declares that migration in `establishedBy`) is listed as `pending … runs after <id>` together with what it is waiting for now. Run it before an upgrade to see the steps.

**Upgrade verification.** Every release is checked by the mandatory upgrade suite, `npm run test:upgrade` (acceptance rows U1–U8, `scripts/upgrade-harness/README.md`): a pre-tenancy synthetic install and a sanitised production snapshot are upgraded in single mode, switched to multi mode, interrupted half-way and rerun (same end state), listed before applying, and the previous release is started on the upgraded database. Upgrading a single-mode install leaves it startable by the previous release; the switch to multi mode drops the global User identity uniques and is a one-way step (roll back by restoring the backup taken before the switch).

Migrations are applied only by running `migrate.js` yourself; the server does not apply them on start. Current data migrations:

| Migration | What it does |
|---|---|
| `0003_rotate_seed_passwords` | Gives demo-data (`isSeed`) accounts a random password and ends their sessions (seed accounts are rejected at login regardless) |

**Accounts without a tenant after an upgrade (single mode).** The tenancy backfill (`0005`) stamps every legacy document once. A document written without `tenantId` after it finished (an old process still running during the upgrade, a restored dump, a manual import) stays unstamped, and such an account cannot play scoped flows such as in-house rounds. In single mode the server logs one warning at start when user accounts without `tenantId` exist (`[tenancy] N user account(s) have no tenantId …`). Repair it, after a backup:

```bash
node server/scripts/tenancy-restamp.mjs --dry-run   # counts per collection, writes nothing
node server/scripts/tenancy-restamp.mjs             # stamps the default tenant, reports counts
```

It uses the backfill's collections and rule (`tenantId` missing or `null`), never touches a stamped document, and can be re-run at any time (a second run reports 0). In multi mode it refuses and exits with code 2. Details: [02 · Tenancy migrations](02-yapilandirma.md#tenancy-migrations-and-indexes-ip-2).

Historic duplicate ledger rows are not a migration: preview and clean them with `node server/scripts/ledger-dedupe.mjs [--commit]` ([details](09-bilinen-kisitlar.md#financial-ledger--double-writes-resolved-2026-10-03)).

### Seeding

```bash
node server/scripts/seed.js
node server/scripts/seed.js --admin   # also creates the first admin from ADMIN_USERNAME / ADMIN_EMAIL / ADMIN_PASSWORD (e-mail pre-verified)
```

(`--admin` additionally creates an admin from `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` environment variables; without it only default site settings are seeded and no user is created.)

If site settings (`Setting` collection) have never been written, `healthcheck.js` shows this as a warning and recommends this command. If you've already run through the setup wizard (`/install`), this step was done automatically — no need to run it again.

## Common installation issues

- **"Cannot connect to MongoDB"** — check that `MONGODB_URI` is correct and that you've added the IP of the server you're installing from to the allowed IP list of your MongoDB server. `node server/scripts/healthcheck.js` shows this on the first line.
- **Crashes with "JWT_SECRET undefined" error** — make sure the `.env` file is in the `server/` directory (manual installation) or in the root `.env` that Compose reads as `env_file` (Docker), and that no required fields are left empty.
- **`/install` says "system already installed" but I forgot my admin password** — the wizard won't re-run for security reasons while an `admin` role user exists; use the password reset flow (in-app "forgot my password") or direct database access.
- **Casino games do not load / `503 MODULE_NOT_INSTALLED` on `/api/igames`** — the Casino Content add-on is not installed in this deployment (see [Add-on modules](#add-on-modules-in-house-games-sports-betting-casino-content)); if it is installed and returns a provider-not-configured response, the provider token is missing (see [02 — Configuration § Casino provider](02-yapilandirma.md)).
- **`503 MODULE_NOT_INSTALLED` on `/api/provider/v1` or `/api/inhouse-provider`** — the In-house Games add-on is not installed (no error is logged because the optional import fails silently). If it is installed, check the server log for a missing `GAME_HOST_URL`, `GAME_HOST_SECRET`, or `PROVIDER_SESSION_SECRET` configuration value.
- **Mongo error `Transaction numbers are only allowed on a replica set member or mongos`** — MongoDB runs as a standalone instance; run it as a replica set (see Requirements).

## Add-on modules (In-house Games, Sports Betting, Casino Content)

The core platform is the base product. **In-house Games (15 games), Sports Betting and Casino Content are separate paid add-ons.** In the code they live in three **private git submodules** under `server/src/premium/` (see `.gitmodules`):

| Add-on | Submodule path | Repository | What it contains |
|---|---|---|---|
| In-house Games | `server/src/premium/inhouse-provider` | `AfiliKod/vip90-bet-inhouse` | game engine + math (runs inside the main Node process), `game-host/` (separate React/Vite front end) |
| Sports Betting | `server/src/premium/betting` | `AfiliKod/vip90-bet-betting` | settlement, odds sync jobs, client of the hosted odds feed |
| Casino Content | `server/src/premium/igames` | `AfiliKod/vip90-bet-igames` | casino content aggregator integration, callback, session reconciliation |

`/game-host` at the repository root is a symlink to `server/src/premium/inhouse-provider/game-host`. **Live Casino (real dealer tables) is a planned future update; there is no code for it in this release.**

### How the core behaves without an add-on

`server/src/app.js` and `server/src/server.js` import the add-ons dynamically and tolerate their absence: the server starts, and `/api/igames`, `/api/provider/v1` and `/api/inhouse-provider` answer `503 MODULE_NOT_INSTALLED`. On top of that each module has an on/off switch and a licence gate (see [03 — Module System](03-modul-sistemi.md)).

### Getting the add-on code

The three repositories are private. How a buyer receives access (repository invitation, archive, token) is a sales/support matter — **not documented in the code; unverified.** Once you have access, in a git clone:

```bash
git submodule update --init --recursive      # fetches the three add-ons
```

If you deploy from CI, the job needs read access to the add-on repositories to fetch the submodules; without it, deploy the add-on files another way. `game-host` is a separate app and is built and hosted on its own.

### In-house Games

1. **Engine** — nothing to start: it is loaded into the main server process once the submodule is present. Set these in `.env` (all in `server/.env.example`):
   - `GAME_HOST_URL` — public address of the game-host front end (comma-separated list allowed); also added to the server's CORS list.
   - `GAME_HOST_SECRET` — signs the 60-second launch token. Must differ from `JWT_SECRET`.
   - `PROVIDER_SESSION_SECRET` — signs the ~15-minute game session token; a third, different secret.
   - `OPERATOR_SECRET_ENCRYPTION_KEY` — 64 hex characters (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`); encrypts the operator API secret.
   - `INHOUSE_PROVIDER_API_BASE`, `INHOUSE_PROVIDER_API_KEY_ID`, `INHOUSE_PROVIDER_API_SECRET` — filled with the output of step 2.
   The server logs a missing-environment-variable message at startup if `GAME_HOST_URL`, `GAME_HOST_SECRET`, or `PROVIDER_SESSION_SECRET` is missing.
2. **Create "Operator #1"** (this site as its own provider tenant), from `server/`:
   ```bash
   node src/premium/inhouse-provider/engine/scripts/migrations/create-operator-one.mjs
   ```
   It prints `INHOUSE_PROVIDER_API_BASE/KEY_ID/SECRET` **once** (the secret is not shown again) — paste them into `.env`. On an installation that already had in-house games before the multi-operator architecture, run `node src/premium/inhouse-provider/engine/scripts/migrations/add-operator-to-game-settings.mjs` afterwards.
3. **Build and host the game front end** (`game-host`, a separate Vite app, **not built by `npm run build` or by the Docker image or by the deploy workflow**):
   ```bash
   cp server/src/premium/inhouse-provider/game-host/.env.example server/src/premium/inhouse-provider/game-host/.env
   # VITE_API_BASE_URL (must include /api), VITE_SOCKET_BASE_URL, VITE_MAIN_APP_URL — baked in at build time
   npm run build:game-host          # output: game-host/dist
   ```
   Serve `dist/` as static files on its own origin (the add-on's own docs use a `games.` sub-domain with its own vhost/certificate) and set `GAME_HOST_URL` to that origin. For local development: `npm run dev:games` (port 5174).
4. Enable the module under **Settings → Modules** (card *In-house Games*). Per-game settings are under **Products → In-house Games** (`/admin/game-settings`).

*Not verified here:* the exact hosting layout of the front end in production (the code only requires a reachable origin) and whether the `walletCallbackUrl` / `allowedIPs` values written by `create-operator-one.mjs` (`http://localhost:<PORT>/...`, `127.0.0.1`) suit a Docker deployment — inside the `app` container `localhost` is the app itself, so it should; **unverified**.

### Sports Betting

Odds data (live and upcoming events, odds, scores) is **not** part of the add-on: it comes from the hosted VIP90 odds feed. There is no odds service to install or run.

1. **API key** — your account on the developer portal (`https://developers.vip90.bet`, opened by invitation) creates the key (`odp_…`, shown once). The portal also has the API documentation; your plan sets which sports you receive and the request limit.
2. **Main server `.env`**:
   ```bash
   ODDS_PROVIDER_API_BASE=https://feed.vip90.bet
   ODDS_PROVIDER_API_TOKEN=odp_…        # the key from the portal
   ```
   `ODDS_PROVIDER_MANAGEMENT_SECRET` is not needed. If you restrict the key to IP addresses in the portal, add the server's outgoing IP address.
3. Enable the module under **Settings → Modules** (card *Sports & Live Betting*). Sports categories shown on the site are managed under **Products → Sportsbook → Categories** (within the sports your plan includes).
4. The live and upcoming sync jobs started by the server pull the feed over REST and keep a Socket.IO connection for live updates; `ODDS_PROVIDER`, `ODDS_API_KEY`, `ODDS_API_SPORT` have no effect (see [02 — Configuration § Odds](02-yapilandirma.md#odds-sports-betting--sports-betting-add-on)).

### Casino Content

1. Obtain provider credentials from your casino content aggregator: API token, API base, callback token.
2. Enter them either in `.env` (`PALACE_API_BASE`, `PALACE_API_TOKEN`, `PALACE_CALLBACK_TOKEN`) or from **Settings → Modules** (card *Casino Content*, stored encrypted; needs `OPERATOR_SECRET_ENCRYPTION_KEY`). The panel value wins; the `/api/igames` routes accept either since 2026-10-03 (see [09 — Known Limitations](09-bilinen-kisitlar.md#casino-provider-routes-and-setup-wizard-keys--resolved-2026-10-03)).
3. Give the provider your callback URL `https://DOMAIN/api/igames/callback`; requests carry the `callback-token` header.
4. Enable the module under **Settings → Modules**. Provider-side settings (popular games, bonus & freerounds) are under **Products → Casino Provider** (`/admin/igames`).
