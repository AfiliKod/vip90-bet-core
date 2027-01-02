# Configuration

## 1.2.0 Multi-Mode and Capacity Variables

| Variable | Value / behaviour |
|---|---|
| `TENANCY_MODE` | `single` is the default; use `multi` for a central installation. |
| `TENANCY_ENFORCEMENT` | `enforce` is mandatory in multi mode; an explicit value takes precedence in single mode. |
| `JWT_STAFF_SECRET` | Separate staff-token signing key, required in multi mode. |
| `OPERATOR_SECRET_ENCRYPTION_KEY` | Required 64-hex AES-256-GCM key in multi mode. |
| `PLATFORM_HOST` | Platform console/API host, for example `platform.example.com`. **Required in multi mode** (startup error without it). |
| `TRUST_PROXY` | Express `trust proxy`; empty = `1` (one hop). Set it to the real proxy's address when the Node origin is reachable without that proxy. |
| `AUDIT_RETENTION_DAYS` | Multi modda en az `1825`. |
| `SCOPE_GATE_ENV` | Empty, `staging`, or `production`; enables scope-gate clean-day counting. |
| `CAPACITY_SOCKETS_P95` | Positive number; defaults to `2000`. |
| `CAPACITY_EVENT_LOOP_P99_MS` | Positive number; defaults to `100`. |
| `CAPACITY_CPU_PCT` | Positive number; defaults to `70`; CPU requires three windows in the last seven days for `exceeded`. |

The sampler takes socket/CPU samples every 10 seconds and records a `CapacityWindow` every 15 minutes. These settings change evaluation thresholds only; they do not add horizontal scaling.

There are two layers: **`.env` file** (requires restart, server setup) and **panel-managed settings** (effective immediately, operator's daily work — stored in the database).

Some integration credentials exist in both layers: the value saved from the admin panel (encrypted in the database) wins, an empty panel value falls back to the environment variable. **Saving a secret field from the panel requires `OPERATOR_SECRET_ENCRYPTION_KEY`** (64 hex characters) in `.env`; without it the save fails.

**The `.env` fallback is single-mode only.** Under `TENANCY_MODE=multi` a tenant that has not saved a credential in the panel gets the field's own default (empty for credentials), **never** the server's `SMTP_PASS`, `SLIKAIR_SECRET_KEY`, `TWILIO_AUTH_TOKEN`, `SUMSUB_SECRET_KEY` and so on — otherwise every tenant would silently share the first operator's accounts. Only platform-wide settings (Sentry, Turnstile, alert channels) keep reading their `.env` default. Existing single installs see no change; see [Multi-tenant settings resolution](#multi-tenant-settings-resolution).

## `.env` variables
### Multi-Operator Tenancy, Platform, and Retention

This group has no separate environment variables for partners or billing: partner permissions, commercial terms, fee plans, and NGR definitions are managed in the platform database. These are all environment values the code reads for this purpose:

| Variable | Single mode | Multi mode |
|---|---|---|
| `TENANCY_MODE` | Empty or `single`; this is the default. | `multi` enables the central installation. |
| `TENANCY_ENFORCEMENT` | When empty, `off` until G3 backfill is complete, then `log`; `off`/`log`/`enforce` can be explicitly selected. | Always `enforce`; another explicit value is a startup error. |
| `JWT_STAFF_SECRET` | Optional; when empty, the staff token still uses the primary JWT secret with a separate audience. | Required. |
| `OPERATOR_SECRET_ENCRYPTION_KEY` | Required to encrypt panel secrets. | Required; 64 hexadecimal characters. |
| `PLATFORM_HOST` | Not required. | **Required**: platform host for platform/partner APIs and `/console`, for example `platform.example.com` (a bare host, or an origin such as `https://platform.example.com`; no path). Empty or a value with a path, query or credentials prevents startup. |
| `SCOPE_GATE_ENV` | Optional measurement label. | When `staging` or `production` is selected, records N6 scope violations by day; no measurement when empty. |
| `CAPACITY_SOCKETS_P95`, `CAPACITY_EVENT_LOOP_P99_MS`, `CAPACITY_CPU_PCT` | Optional; defaults are 2000 / 100 / 70 when empty. | Capacity thresholds (15-minute window): socket p95, event-loop p99 (ms), CPU average (%). Measurement runs in both modes; invalid values use defaults. |
| `AUDIT_RETENTION_DAYS` | Optional. | At least `1825`; a lower or invalid value prevents startup. |
| `DEMO_BOTS`, `DEMO_FAKE_WINNERS`, `DEMO_INSTANT_DEPOSIT`, `DEMO_DATA` | `true` enables the relevant demo feature. | All must be `false`; `true` is a startup error. |
| `LEGAL_ENTITY_NAME`, `LEGAL_ENTITY_REGISTRATION_NO`, `LEGAL_ENTITY_ADDRESS` | Read when the default Tenant is first created; stored in the database thereafter. | Per-operator provisioning/console data is used; a shared `.env` value is not used as an operator secret or setting. |

`PLATFORM_HOST` accepts a host name or an origin with a scheme; `platform.example.com` is sufficient. Platform paths are matched by host name (a port in the `Host` header is ignored). See [12 — Multi-Operator Installation](12-cok-operator.md) for the detailed operating flow.

A process started with `TENANCY_MODE` unset or `single` refuses to boot against a central database: at startup the server counts tenants that are not `closed`, and with more than one it logs `TENANCY_MODE_MISMATCH` and exits — start it with `TENANCY_MODE=multi`. Before this guard, such a misconfigured process re-created the old global unique indexes on `User` through Mongoose autoIndex and silently broke per-tenant uniqueness. Single-tenant installs and correctly configured multi installs are unaffected; automatic index building only pauses until this check passes (`server/src/tenancy/modeGuard.js`).


Description of the keys in `server/.env.example`, checked against the code that reads them. Example files contain a few variables the code does **not** read; those are marked below (and the root `.env.example` is an older file that additionally lists variables that no longer exist, such as the rate-limit tunables). In the Docker path the file is the root `.env` (see `.env.docker.example`), not `server/.env`.

### Database

| Variable | Required | What it does |
|---|---|---|
| `MONGODB_URI` | Yes | Database connection address. Must point to a **replica set** (multi-document transactions are used). In Docker it is set by `docker-compose.yml` (`mongodb://mongo:27017/betzone?replicaSet=rs0`) and overrides any value in `.env` |
| `MONGO_MAX_POOL_SIZE` / `MONGO_MIN_POOL_SIZE` | No | Connection pool settings, default (20/5) is sufficient for most setups |

### Server / session

| Variable | Required | What it does |
|---|---|---|
| `PORT` | No (default 3001) | Port the API server listens on |
| `NODE_ENV` | Yes (`production`) | Development/production behavior difference (rate limit, cookie security, etc.) |
| `CLIENT_URL` | Yes in `TENANCY_MODE=single` (`multi`: no) | Your own domain. In **single** mode it is the canonical origin for email links, OAuth returns, the Slikair webhook/redirect URLs and the support-assistant `HTTP-Referer` (the **first** entry of a comma-separated list), and the whole list is added to CORS — put the address players use first. In **multi** mode the site URL and CORS list come from the `Domain` collection instead (see [Multi-tenant settings resolution](#multi-tenant-settings-resolution)); the variable is not required and not used there. `server/scripts/healthcheck.js` only requires it in single mode |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | Yes | Session token signing keys — must be changed before going to production (`openssl rand -base64 64`; `healthcheck.js` requires at least 32 characters) |
| `E2E_TEST` | No | `true` relaxes rate limits and login throttling the same way `NODE_ENV=test` does; only for end-to-end test runs, never in production |
| `ROUTE_404_REPORT_ONLY` | No (default: unset = enforcement on) | Set to `1` to make the SPA route 404 a **report-only** mode: unknown URLs are logged instead of answered with `404`, and everything keeps returning `200` (previous behavior). Used for the first deployment phase; see [SEO settings — Real 404](../seo-settings.md). Unknown routes are only logged when the client build wrote `client/dist/routes.json` |
| `RAILWAY_PUBLIC_DOMAIN` | No | Set automatically by Railway; when present, `https://<value>` is added to the allowed origins in both modes |
| `EMAIL_VERIFICATION_REQUIRED` | No (default: required only when `NODE_ENV=production`) | `true`/`false` overrides the default. When not required, `POST /auth/register` creates the account with `emailVerified: true`, sends no verification mail and returns an access token (the player is signed in at once), and login does not check verification. Set `false` on a test server that runs with `NODE_ENV=production`. Admins can always mark an email verified from the user panel |
| `EMAIL_VERIFICATION_CUTOFF` | No | ISO 8601 date — users who registered before this date are exempt from email verification (grandfathering). If empty, the code default `2026-07-14T00:00:00Z` applies. Demo-data (`isSeed`) accounts can never log in regardless of this date |

### Rate limiting

There are **no environment variables** for rate limiting. The limits are constants in `server/src/middleware/rateLimit.js` (global 1200 requests / 15 min per IP, stricter limits for registration, login, e-mail flows, financial endpoints, spin, admin 2FA). `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX` and `FINANCIAL_RATE_LIMIT_MAX` that appear in the root `.env.example` are not read by any code. The full table is in [05 — API Reference § Rate limiting](05-api-referansi.md). Changing a limit means editing the file. The counters live in the process; with `REDIS_URL` set they live in Redis and every app server counts against the same limit (see [Several app servers](#several-app-servers)). In single mode the key is the client IP, as before. In multi mode the player-facing and operator-staff limiters count per tenant + IP, so one operator's traffic never uses up another operator's budget, behind a platform-wide per-IP ceiling of 4 × the limit (`IP_CEILING_MULTIPLIER`); details and the per-limiter scope in [05 — API Reference § Rate limiting](05-api-referansi.md#rate-limiting). Operators cannot change the limits.

### Player interface (client build)

| Variable | Required | What it does |
|---|---|---|
| `VITE_PLAYER_UI` | No (default `classic`) | Read when the client is built (`client/src/playerUi.js`; the process environment, then `client/.env*`). `classic` or unset keeps the player interface as before. `redesign` builds the redesigned shell and pages (`docs/DESIGN-SYSTEM.md`): side navigation, `/` lobby, new `/login`, and the redesign-only routes `/catalog`, `/catalog/:slug`, `/account`, `/help-center`, which the classic build leaves out of `client/dist/routes.json` (the server answers 404). Any other value means `classic`. Changing it needs a client rebuild |
| `VITE_SITE_NAME` | No | Fallback site name for a static preview served without the API; the operator's `branding.siteName` from `/api/branding` always wins |

### Icons and images (front-end weight)

- **Icon font.** Player pages load a subset of the Material Symbols font (`client/public/fonts/material-symbols-outlined-subset.woff2`, ~80 KB) instead of the full set (~3.9 MB). It holds the glyphs listed in `material-symbols-outlined-subset.json` next to it. The admin panel switches to the full set, because admins can type any glyph name (chat room icons, for example). If you use a new icon on a player page, add it with `node client/scripts/icon-subset.mjs add <name>`; the script rebuilds the font from the Google Fonts API. `client/test/iconSubset.test.js` fails when the code uses an icon that is not on the list. Without that step, the icon shows as its name in plain text.
- **Images.** Game cards, banners and login backgrounds are WebP (`client/public/images/**/*.webp`). The PNG originals stay in place for links and saved banner settings that still point at them. The service worker no longer precaches `public/images`; images come from the normal HTTP cache.

## Casino provider (Igames) — Casino Content add-on

| Variable | Required | What it does |
|---|---|---|
| `PALACE_API_BASE` / `PALACE_API_TOKEN` / `PALACE_CALLBACK_TOKEN` | If the Casino Content add-on will be used | Casino content provider access credentials (the `PALACE_*` variable names are historical identifiers in the code). They can also be entered from **Settings → Modules → Casino Content** (stored encrypted, panel wins over `.env`); the `/api/igames` routes accept a token saved in the panel as well (fixed 2026-10-03) |
| `IGAMES_CALLBACK_ALLOWED_IPS` | Recommended with the add-on | Comma-separated IPs/CIDRs of the provider's callback servers (ask the provider; it documents no callback signature). When set, `POST /api/igames/callback` from any other address answers `401 {code:1001}` before the token check. Unset: token only, with a warning at start-up. Same parser and client-IP rule as `ADMIN_ALLOWED_IPS` (invalid entries ignored and logged; no valid entry → every callback refused, so a wrong list stops all callbacks). Behind Cloudflare and a reverse proxy, restore the real client IP at the proxy first, or use `ADMIN_IP_TRUST_CF_HEADER=true` (shared with the admin allowlist; only when the origin accepts Cloudflare traffic alone) — **verify with a test callback on your own deployment** |

The code lives in the paid add-on `server/src/premium/igames`; without it the variables do nothing. See [01 — Installation § Add-on modules](01-kurulum.md#add-on-modules-in-house-games-sports-betting-casino-content).

### In-house games — In-house Games add-on

| Variable | Required | What it does |
|---|---|---|
| `GAME_HOST_URL` | If the add-on is installed | Public origin of the separate `game-host` front end (comma-separated list allowed); added to CORS |
| `GAME_HOST_SECRET` | If the add-on is installed | Signs the 60-second launch token; must differ from `JWT_SECRET` |
| `PROVIDER_SESSION_SECRET` | If the add-on is installed | Signs the ~15-minute game session token; a third, different secret |
| `INHOUSE_PROVIDER_API_BASE` / `INHOUSE_PROVIDER_API_KEY_ID` / `INHOUSE_PROVIDER_API_SECRET` | If the add-on is installed | Output of `node src/premium/inhouse-provider/engine/scripts/migrations/create-operator-one.mjs` (ships with the in-house add-on); after a key rotation from the panel the encrypted value in the database is used instead |
| `OPERATOR_SECRET_ENCRYPTION_KEY` | Yes for any secret saved from the panel | AES-256-GCM key, 64 hex characters (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Never replace it in place: it remains the legacy key that decrypts existing values. May live in `.env` or a credential file (`SECRETS_DIR` / `$CREDENTIALS_DIRECTORY`) |
| `OPERATOR_SECRET_KEYRING` / `OPERATOR_SECRET_CURRENT_KEY_ID` | No | Key rotation for panel-saved secrets, player/staff 2FA secrets, and KYC/screening credentials: extra keys as `id:hex64[,id:hex64]` and the key id used for new writes (`k:<id>:…`). Opt-in: without a current id the stored format stays unchanged. Move existing records with `node server/scripts/reencrypt-secrets.mjs` (dry run) and `--commit`. Validated at boot (`server/src/config/secretBoot.js`) |
| `SECRETS_DIR` / `ALLOW_PLAINTEXT_WALLET_KEYS` | No | Secret source policy (`server/src/config/secrets.js`, `secretPolicy.js`): CORE-owned secrets (`CRYPTO_SEED_PHRASE`, `HOT_WALLET_PRIVATE_KEY`, `OPERATOR_SECRET_*`, `JWT_*`) may come from either the environment or a credential file named like the variable under `SECRETS_DIR` or systemd's `$CREDENTIALS_DIRECTORY` (`LoadCredential=`). Setting the same secret in both places stops the boot. Credential files must be regular files with mode `0400`, `0440` (systemd `LoadCredential=` default), `0600`, or `0640` (world-accessible, group-writable, and executable files are refused). In `NODE_ENV=production`, plaintext `CRYPTO_SEED_PHRASE` or `HOT_WALLET_PRIVATE_KEY` in the environment stops the boot unless `ALLOW_PLAINTEXT_WALLET_KEYS=1` (break-glass: loud boot warning and `secrets.breakGlass` in `GET /api/admin/health`); other CORE secrets in `env` log a warning. Non-custodial chain signing keys (`NC_*_KEY`) and AWS KMS signer backends belong to the optional NC product module, not CORE |
| `OPERATOR_ORIGIN_CACHE_TTL_MS` / `WALLET_CALLBACK_MAX_RETRY_ATTEMPTS` / `WALLET_CALLBACK_RETRY_BASE_MS` | No | Tuning values in `server/.env.example` (defaults 30000 / 10 / 5000) |
| `INHOUSE_SESSION_MAX_MINUTES` | No | Default cap on one in-house play session, in minutes (default `120`, clamped to 5–1440). If the player set their own session limit on the Responsible Gaming page, **the player's shorter limit wins**. When the cap is reached the session is closed (`closeReason: 'max_duration'`), the next `POST /api/inhouse-provider/launch` starts a new one and further rounds are rejected with `SESSION_LIMIT_REACHED`. The engine's own in-memory session is not closed by this (see [09](09-bilinen-kisitlar.md)) |
| `INHOUSE_IDLE_SETTLE_MINUTES` | No | How long a custodial round (Mines, Hilo, Blackjack, Video Poker) may sit untouched before the engine closes it, in minutes (default `20`). The round is closed in the player's favour: the revealed tiles are collected at the current multiplier, Blackjack stands, Video Poker holds all five cards, and a round with nothing revealed is refunded. A round that is debited but never settled — a crash, or an older version — is refunded the same way. The sweep runs every 60 seconds inside the provider process; it needs no separate job |
| `OPERATOR_ONE_WALLET_CALLBACK_URL` / `OPERATOR_ONE_ALLOWED_IPS` / `OPERATOR_ONE_API_BASE` | No | Override the defaults that `create-operator-one.mjs` writes (single-machine `localhost` callback and `127.0.0.1,::1`); needed for Docker or a remote game-host. Same as the script's `--callback-url`, `--allowed-ips`, `--api-base` flags |

If the add-on is installed and one of `GAME_HOST_URL`, `GAME_HOST_SECRET`, `PROVIDER_SESSION_SECRET` is missing, the server logs a missing-environment-variable message at startup and the games may fail at runtime.

### Payment / crypto

| Variable | Required | What it does |
|---|---|---|
| `CRYPTO_SEED_PHRASE` | If crypto payment will be used | HD wallet mnemonic: per-user deposit addresses (and the hot wallet at index 0) are derived from it. Without it `GET /api/crypto/deposit-address` and `POST /api/crypto/check-deposit` answer `503`. In `NODE_ENV=production` a plaintext value in the environment stops the boot — keep it in a credential file under `SECRETS_DIR` or systemd `LoadCredential=` (mode `0400` or `0440`), or set `ALLOW_PLAINTEXT_WALLET_KEYS=1` only as a temporary break-glass |
| `HOT_WALLET_PRIVATE_KEY` | No | If set, used as the hot wallet signer for withdrawals instead of deriving it from the seed phrase. Same production plaintext guard as `CRYPTO_SEED_PHRASE` |
| `TRON_NETWORK` | No (default `mainnet`) | `mainnet`, `shasta` or `nile`. A network saved in the admin panel wins over this variable (see below) |
| `USDT_TRY_RATE` | If crypto payment will be used | USDT→site currency fixed rate (market price is not fetched automatically, updated manually). Code default is `1` if unset or invalid (non-numeric, ≤ 0 or above 1e6; logged); the example file uses `35`. A rate saved in the admin panel wins over this variable (see below) |
| `TRONGRID_API_KEY` | — | Listed in the example files but **not read by any code** (`cryptoService.js` calls TronGrid without a key); setting it has no effect |

Auto-credit/auto-withdraw thresholds (defaults: 100 USDT / 15 USDT), the rate and the network can be changed from **Settings → Modules → Crypto Payment Gateway** (`PUT /admin/crypto/settings`). Saved values are stored in the database (`Setting` `crypto.settings`) and survive restarts; only the keys you save are stored, and a saved key **wins over** `USDT_TRY_RATE` / `TRON_NETWORK`, so changing the variable later has no effect on it. Keys never saved keep following the variables. The settings are re-read at start-up and at most every 30 s on the deposit/withdraw paths; run a single instance (other instances' remaining readers only pick up a change after a restart). After installing the crypto module on an existing database, run `node server/scripts/migrate-crypto-index.mjs` (dry run, then `--commit`) once: it seeds the deposit-address counter and adds a unique index on `cryptoDepositIndex` (it refuses while two users share an index; `--fix` moves the newer ones to a new address).

### Slikair payment gateway

| Variable | Required | What it does |
|---|---|---|
| `SLIKAIR_MERCHANT_ID` / `SLIKAIR_MERCHANT_TOKEN` / `SLIKAIR_SITE_ID` / `SLIKAIR_BASE_URL` / `SLIKAIR_WEBHOOK_SECRET` | If Slikair will be used | Merchant credentials (sandbox base URL by default). Can be entered from **Settings → Modules → Slikair Payment Gateway** (stored encrypted, panel wins). The webhook secret is not used for signature verification, see [09](09-bilinen-kisitlar.md) |
| `API_BASE_URL` | No | Public URL that is sent to Slikair as the webhook target; when empty the resolved site base URL is used — the tenant's primary `Domain` in multi mode, the first `CLIENT_URL` origin in single mode |

### AI support assistant

| Variable | Required | What it does |
|---|---|---|
| `AI_HELP_BASE_URL` | No (default OpenRouter) | The LLM API address the support chatbot talks to |
| `AI_HELP_API_KEY` | No | If empty, chatbot returns "currently under maintenance, open a ticket" — doesn't crash |
| `AI_HELP_MODEL` | No (code default `meta-llama/llama-3.1-8b-instruct:free`; `server/.env.example` suggests `anthropic/claude-3-haiku`) | Model ID to use |

This trio powers a real document-based chatbot that reads and parses `docs/product/*.md` and `CHANGELOG.md` — see [06 — FAQ](06-sss.md). Note: the Docker image does **not** copy `docs/` or `CHANGELOG.md`, so in the Docker path the knowledge base is empty (the server logs `[Chatbot] Failed to read docs/product/`) unless you add them to the image.

### Email

| Variable | Required | What it does |
|---|---|---|
| `SMTP_HOST` / `SMTP_PORT` (default 587) / `SMTP_SECURE` (default false) / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` (default `noreply@vip90.bet`) | Yes (here or in the panel) | Outgoing mail server for verification, password reset and the system emails. Can be entered from **Settings → Modules → Email Gateway** (password stored encrypted, empty panel fields fall back to these variables; the card has a test-mail button) |
| `SMTP_FROM_NAME` | No | Display name in the `From` header; empty means the site name |
| `SMTP_PROVIDER` | No | `mailtrap`, `mailgun`, `ses`, `postmark` or `custom` — pre-fills the panel form and labels the service. For `mailtrap` it is **load-bearing**: with a token present, sending goes through the Mailtrap Email API instead of SMTP (`emailConfig.resolveEmailMode`) |
| `MAILTRAP_TOKEN` | No (required for Mailtrap sending) | Mailtrap Sending API token (Mailtrap → Settings → API Tokens, Admin access). Stored encrypted in the panel too (SMTP password and this token share the `smtp.*` settings store). With `SMTP_PROVIDER=mailtrap` — or with no SMTP host at all — this is the sending credential |
| `MAILTRAP_SANDBOX` | No (default `false`) | `true`: emails go only to a Mailtrap Sandbox inbox, no real recipient is contacted. The server logs a warning on every transport (re)build so a live site cannot silently stay in sandbox |
| `MAILTRAP_INBOX_ID` | With sandbox | Numeric Mailtrap Sandbox inbox ID; required when `MAILTRAP_SANDBOX=true` |
| `MAIL_SUPPRESS_EMAIL_DOMAINS` | No (default `seed.local,test.local,local`) | Recipient domains that must **never** receive mail, comma separated. Each entry also covers its subdomains, and `local` covers every reserved `.local` address (demo/seed and e2e accounts). Enforced at the transport boundary (`sendEmail`) and in campaign audience selection, so no provider emission and no delivery-log row is produced. Set it empty to disable |
| `SMTP_GATEWAY_ENABLED` | No (default `true`) | The Email Gateway switch. `true`: the transport uses the panel values (panel wins, empty fields fall back to `.env`). `false`: the transport uses **only** the `.env` values and ignores the panel. The switch in the card header writes the same setting, which wins over this variable |
| `MAIL_SEND_BATCH_LIMIT` | No (default 500, max 5000) | Maximum recipients of one bulk system-email send |
| `MAIL_SYSTEM_DISABLED` | No | `true` stops every system email (event-triggered and bulk); for tests or maintenance |

Email templates, sender identities, the delivery log and test sends are on the **Communication** page (`/admin/communications?channel=email`); see [`docs/mail-templates.md`](../mail-templates.md).

**Per-tenant transport.** Under `TENANCY_MODE=multi` every `SMTP_*` / `MAILTRAP_*` variable above is ignored for sending: each tenant's transporter and Mailtrap client are built from its own **Settings → Modules → Email Gateway** values and kept in a separate pool, so one tenant's credentials (or a change to them) never touch another tenant's connection. A tenant with neither SMTP nor Mailtrap configured has no sender (`mode: 'none'`): `sendEmail` logs a mock line and returns `{ mock: true }` **in every environment** (the panel's test-email button answers `400 MAIL_PROVIDER_NOT_CONFIGURED`), so a half-provisioned tenant's mail is never sent through the server's own mailbox. The pooled transporter is rebuilt only when that tenant's connection fields change; another tenant's live connection is left alone. `MAIL_SUPPRESS_EMAIL_DOMAINS`, `MAIL_SYSTEM_DISABLED` and `MAIL_SEND_BATCH_LIMIT` stay server-wide.

### SMS (SMS Gateway module)

| Variable | Required | What it does |
|---|---|---|
| `SMS_PROVIDER` | No | Only `twilio` is supported |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | If SMS will be used | Twilio credentials |
| `TWILIO_FROM_NUMBER` / `TWILIO_MESSAGING_SERVICE_SID` | One of them, if SMS will be used | Sender: an E.164 number or a Messaging Service SID |
| `TWILIO_DEFAULT_COUNTRY_CODE` | No | Country code applied to numbers written without `+`/`00`; without it such numbers are rejected rather than guessed |
| `SMS_ACCOUNT_TYPE` / `SMS_TRIAL_SIGNUP_COUNTRY` | No | `unknown`, `trial` or `paid`, and the trial account's sign-up country. The real account type is read from the Twilio API; these are fallbacks |

All of them can be entered from **Settings → Modules → SMS Gateway** (Auth Token stored encrypted, requires `OPERATOR_SECRET_ENCRYPTION_KEY`; panel wins over `.env`). The module must also be switched on. Templates, campaigns, automations and the delivery log are on the **Communication** page (`/admin/communications?channel=sms`); see [`docs/sms-gateway/README.md`](../sms-gateway/README.md).

### Monitoring / alerts

| Variable | Required | What it does |
|---|---|---|
| `SENTRY_DSN` | No (recommended) | Error tracking |
| `ALERT_WEBHOOK_URL` | No (recommended) | Operational alerts (e.g., Slack webhook). Can also be set in **Settings → General → Alert Channels**, which wins over the variable |

### Security / bot protection

| Variable | Required | What it does |
|---|---|---|
| `TURNSTILE_SECRET_KEY` (old name `TURNSTILE_SECRET` still accepted) / `TURNSTILE_SITE_KEY` / `DISABLE_TURNSTILE` | — | Cloudflare Turnstile bot protection, **off by default**. It turns on when **both** the secret and the site key are set (`DISABLE_TURNSTILE=true` forces it off). Then `POST /api/auth/register`, `/login` and `/forgot-password` require a valid `turnstileToken` (`400 TURNSTILE_REQUIRED` / `TURNSTILE_FAILED`), and the login/register and forgot-password pages render the widget (`GET /api/auth/turnstile-config` hands the site key to the client). If Cloudflare is unreachable, verification fails open (rate limits still apply). Source: `server/src/middleware/turnstile.js` |
| `ADMIN_ALLOWED_IPS` | — | Comma-separated IPs/CIDRs (IPv4 and IPv6). **Off by default**; when set, `/api/admin/*` answers `403 ADMIN_IP_NOT_ALLOWED` to any other address (a list with no valid entry fails closed). The client IP is `req.ip` (`trust proxy` 1); `CF-Connecting-IP` is only honoured with `ADMIN_IP_TRUST_CF_HEADER=true`. Behind Cloudflare plus another proxy (e.g. nginx) `req.ip` may be the edge address: configure real-IP handling at the proxy, or enable the header flag only if the origin accepts traffic from Cloudflare alone — **verify on your own deployment**. Scope: every staff endpoint (everything behind `requireAdmin`: `/api/admin/*`, ticket and chat admin, `/api/bank/admin/*`, crypto settings and hot-wallet balance, `POST /api/auth/2fa/{setup,verify,disable}`, the Casino Content add-on's staff routes), the admin path of KYC document download and the live admin socket room. Login (`/api/auth/login`, `/api/auth/2fa/login`) is outside it, so staff can log in from anywhere but get `403` on every staff screen. The variable is read at start-up: fixing a lock-out means editing `server/.env` and restarting. Source: `server/src/middleware/adminIpAllowlist.js` |
| `LEGAL_VERSION` | — | Not an environment variable: the terms version label is the constant `LEGAL_VERSION = '1.0.0'` in `client/src/data/legalContent.js` |

### Tenancy and demo flags

The tenancy switch and the demo feature switches are parsed and validated at start-up by `server/src/config/tenancy.js`. The effective demo flags (never `true` in `multi`) are what `GET /api/admin/demo-flags` reports to the admin client, which hides the matching menu entries.

| Variable | Required | What it does |
|---|---|---|
| `TENANCY_MODE` | No (default `single`) | `single` (one operator, behaviour unchanged) or `multi` (one central installation with tenant-isolated data). Any other value — including a typo such as `mulit` — refuses to start instead of silently falling back to `single` |
| `TENANCY_ENFORCEMENT` | No | What `tenantScoped` does with an unscoped query on a tenant-owned model: `off` (nothing is injected or checked), `log` (injects the tenant inside a tenant context, counts and warns on unscoped queries, never throws) or `enforce` (`500 TENANT_SCOPE`). Unset/empty means `enforce` in `multi`, and in `single` it means `log` once the G3 backfill is recorded complete for every collection, `off` until then (G7; see [Tenant scoping of money and admin paths](#tenant-scoping-of-money-and-admin-paths-ip-5)); an explicit `off`/`log` in `multi` refuses to start |
| `JWT_STAFF_SECRET` | Only with `TENANCY_MODE=multi` (used from İP-3) | Signs staff access tokens; staff and player token audiences remain separate. Unset or empty while `TENANCY_MODE=multi` refuses to start |
| `PLATFORM_HOST` | **Yes with `TENANCY_MODE=multi`** (unused in single) | The Platform Owner console host (İP-9a). `/api/platform/*`, `/api/partner/*` and `/console` are served **only** on this host; a tenant domain answers `404` for them (the request goes through tenant resolution instead). A bare host or an `http(s)://` origin without a path; it is compared with the request's host name (`req.hostname`), ignoring the port. Multi mode **refuses to start** when it is empty or unusable (T9.1 F-7): without it every host, including a tenant's domain or one a client names through `X-Forwarded-Host`, would serve the platform paths. Source: `server/src/config/tenancy.js`, `server/src/middleware/tenantHost.js`, `server/src/app.js` |
| `TRUST_PROXY` | No (default `1`) | Express `trust proxy`: which hops may set `X-Forwarded-For`/`-Proto`/`-Host`, and so `req.ip`, `req.protocol` and `req.hostname` (the host that selects the tenant and the platform host). Empty: `1`, one hop, whoever connects — correct only when **nothing but your reverse proxy can reach the Node port**. When the origin is reachable directly (a public port, a shared network), set the proxy's own address(es)/CIDR(s) or an Express name, comma-separated (for example `loopback` when nginx runs on the same machine, or `10.0.0.2`), **not a hop count**; otherwise a client that reaches the origin chooses its IP and, through `X-Forwarded-Host`, the host and tenant. `false` trusts no proxy; `true` (every hop) is refused at startup; an invalid address stops the start. Also firewall the origin to the proxy. The Socket.IO admin-IP check keeps reading the last `X-Forwarded-For` entry. Source: `server/src/app.js` |
| `GEOIP_DB_PATH` | No | Path of a local MMDB **country** database (for example DB-IP's IP to Country Lite, CC BY 4.0, attribution "IP Geolocation by DB-IP", https://db-ip.com) that the geo-block asks when no trusted country header is present; it looks up `req.ip` (so `TRUST_PROXY` must be right). Unset: the country is unknown, as before. The file is re-read when it changes; download and update it with `node scripts/geoip-update.mjs --out <path>` (monthly cron). See [14 — GeoIP fallback](14-compliance-policy.md#geoip-fallback). Source: `server/src/compliance/geo/geoipLookup.js` |
| `SCOPE_GATE_ENV` | No (multi, N6 telemetry) | e.g. `staging` or `production`. When set, every tenant-scope violation is counted per UTC day in `ScopeGateDay`, so the go-live gates (14 consecutive clean days on staging, 7 on production) can be read at `GET /api/platform/system/scope-gates`. Unset, nothing is recorded. Source: `server/src/platform/services/scopeTelemetry.js` |
| `CAPACITY_SOCKETS_P95` / `CAPACITY_EVENT_LOOP_P99_MS` / `CAPACITY_CPU_PCT` | No (defaults 2000 / 100 / 70) | İP-10a capacity thresholds per 15-minute window: connected-socket p95, event-loop delay p99 in ms, process CPU average in %. The sampler runs in **both** modes (10-second samples, windows kept 90 days in the platform `CapacityWindow` collection). A metric is `approaching` at 70% of its threshold and `exceeded` above it; CPU only becomes `exceeded` after at least 3 windows over the threshold within the last 7 days. Unset/empty or invalid values fall back to the defaults. The evaluation appears in `GET /api/health/status` (`capacity`) and, in multi, at `GET /api/platform/system/capacity` and the console's capacity card. Source: `server/src/services/capacityMetrics.js` |
| `AUDIT_RETENTION_DAYS` | No (default 365 single / 1825 multi) | Audit log retention in days (K24). In `TENANCY_MODE=multi` the value must be at least **1825 (5 years)**: a lower value refuses to start, and the `AuditLog` TTL and post-closure legal retention (`legalRetentionUntil`) floor at 1825 regardless. The live TTL of `auditlogs` and `adminactions` (`createdAt_-1`) follows this value: migration `tenancy-015-audit-ttl-retention` (multi mode) and every server start (both modes) align it with `collMod` (no rebuild). A longer retention is always applied; a shorter one only when this variable is set explicitly, never from the default, so a database with a longer TTL keeps it. Single mode keeps its 365-day default. Source: `server/src/config/auditRetention.js`, `server/src/config/tenancy.js` |
| `DEMO_BOTS` | No (default `false`) | `true` starts the bot-player scheduler and unlocks the UI-less `/api/admin/bots*` API. Off, those endpoints answer `404 DEMO_FEATURE_DISABLED`. Never effective in `multi` |
| `DEMO_FAKE_WINNERS` | No (default `false`) | `true` starts the "Last Winners" simulation and unlocks `/api/admin/fake-winners`; the admin **Bots** entry (that page only manages fake winners) is hidden while it is off. Off, those endpoints answer `404 DEMO_FEATURE_DISABLED`. Never effective in `multi` |
| `DEMO_INSTANT_DEPOSIT` | — | **Demo only, default `false`.** `true` enables `POST /api/transactions/deposit`, which credits a balance **without any payment** (no client calls it; only for a deliberate single-operator test install with an external caller). Off, it answers `404 DEMO_FEATURE_DISABLED`. Ignored when `TENANCY_MODE=multi`. Never enable it on an installation that takes real money. Source: `server/src/config/demoFlags.js` |
| `DEMO_DATA` | No (default `false`) | `true` unlocks `/api/admin/demo-data/*` and restores the live demo simulation at start-up; the **Demo data** admin entry is hidden while it is off. Off, those endpoints answer `404 DEMO_FEATURE_DISABLED`. Never effective in `multi` |

Demo installs must set the flags they use to `true` in `server/.env` before updating; real operator installs need to change nothing.

**Start-up refusal.** The server exits with code 1 — each problem logged as `[tenancy] <problem>` — when `TENANCY_MODE=multi` and `TENANCY_ENFORCEMENT` is anything but `enforce`, when `TENANCY_MODE=multi` and any `DEMO_*` flag is `true`, when `TENANCY_MODE=multi` and `JWT_STAFF_SECRET` or `OPERATOR_SECRET_ENCRYPTION_KEY` (or a configured `OPERATOR_SECRET_KEYRING` + `OPERATOR_SECRET_CURRENT_KEY_ID`) is missing from both the environment and the credentials directory, or when `TENANCY_MODE=multi` and `AUDIT_RETENTION_DAYS` is below 1825 (5 years). Separately, `[secrets]` stops the boot on any multi-source secret conflict (`env` + credential file), invalid credential-file permissions (world-accessible, group-writable, or executable), malformed `OPERATOR_SECRET_*` keyring, or plaintext `CRYPTO_SEED_PHRASE` / `HOT_WALLET_PRIVATE_KEY` in `NODE_ENV=production` without `ALLOW_PLAINTEXT_WALLET_KEYS=1`. Installations that define none of these variables behave exactly as before. Source: `server/src/config/tenancy.js`, `server/src/config/secretBoot.js`.

### Social login

| Variable | Required | What it does |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` / `GOOGLE_LOGIN_ENABLED` | Optional | Fallback for Google login. Normally set in **Settings → Modules → Google Login** (panel values win; the secret is stored encrypted, needs `OPERATOR_SECRET_ENCRYPTION_KEY`). The "Continue with Google" button appears only when the card's switch is on (`GOOGLE_LOGIN_ENABLED`, default on) and the client ID and secret are set. The redirect URI defaults to the first `CLIENT_URL` origin + `/api/auth/google/callback` in single mode; in multi mode it defaults to the tenant's primary verified `Domain` + `/api/auth/google/callback` (never `CLIENT_URL`; without a verified primary domain Google login stays off); register it in Google Cloud Console as an authorized redirect URI. The return address after login follows the tenant's site URL (`Domain`), not `CLIENT_URL` |
| `TELEGRAM_LOGIN_BOT_TOKEN` / `TELEGRAM_BOT_USERNAME` | If Telegram login will be used | Bot for the Login Widget — must be **different** from the admin notification bot (configured in the panel), must be registered with the production domain via `/setdomain` in BotFather |

There is no separate env variable for Web3 wallet login (MetaMask, etc.) — signature verification is done server-side (`ethers`), no external identity information is required.

Google login can also be configured **from the panel** (**Modules → Google Login**), which takes precedence over these variables (DB, with the secret encrypted, > env > derived default). Full setup, flows, account-linking rules and troubleshooting: [`docs/social-login.md`](../social-login.md).

### License (optional module control)

| Variable | Required | What it does |
|---|---|---|
| `LICENSE_SERVER_URL` / `LICENSE_KEY` | No | If defined, module enabled/disabled status is also verified against a central license server. **If not defined, the product runs in "unmanaged" mode: all defined modules are considered licensed** — this is a deliberate default so the product works out of the box |

These two variables are **not** in `server/.env.example` — they are read directly from `process.env` in `server/src/services/licensing/index.js`. If you don't have a license server, you don't need to touch them. The Slikair payment module is exempt from the license check (`licenseExempt`): only its panel switch decides.

### Odds (sports betting) — Sports Betting add-on

The odds data comes from the hosted VIP90 odds feed (`https://feed.vip90.bet`); nothing runs locally. The main server only needs the address and its API key:

| Variable | Required | What it does |
|---|---|---|
| `ODDS_PROVIDER_API_BASE` | If the add-on is installed | Address of the odds feed: `https://feed.vip90.bet` |
| `ODDS_PROVIDER_API_TOKEN` | If the add-on is installed | API key (`odp_…`) created in the developer portal (`https://developers.vip90.bet`). It can also be entered later in **Settings → Modules → Sports & Live Betting** (stored encrypted) |
| `ODDS_PROVIDER_MANAGEMENT_SECRET` | No | Only for a self-hosted feed (VIP90's own installation); not used with the hosted feed |

Which sports you receive and the request limit come from your plan; the key's IP allowlist, extra keys and team members are managed in the developer portal. See [01 — Installation § Sports Betting](01-kurulum.md#sports-betting).

> **Odds come only from the hosted odds feed.** The live and upcoming sync jobs started in `server.js` talk to the feed through `oddsProviderClient`; there is no third-party odds API integration in the core. The legacy The Odds API client (`server/src/services/oddsApi.js`) and `server/src/jobs/dataSync.js` were deleted on 2026-10-03, so `ODDS_API_KEY` and `ODDS_API_SPORT` are not read anywhere. `ODDS_PROVIDER` only names an adapter in the add-on's provider registry (`oddsProviders/`, default `internalProvider`), and nothing calls that registry — treat it as having no effect (add-on code, not re-verified locally: the add-on submodules are not checked out here).

### Tenancy Migrations and Indexes (İP-2)

Every operator-owned (TEN) collection now carries `tenantId`, and the money records carry `currency`. The field is added **without** `required: true` during the transition (G2), so an existing single-operator database keeps validating while documents are still unassigned; strict `required: true` arrives with the enforcement package (İP-8). Two migrations close the gap. Neither runs at server start — like every data migration here, apply them yourself with `node server/scripts/migrate.js` after updating (idempotent: applied migrations are skipped, `server/scripts/healthcheck.js` reports the pending ones). A migration that cannot run on this install yet stays pending instead of being recorded: `0009` (platform bootstrap) and `0010` (per-tenant User identity uniqueness) only run in multi mode, so on a single-mode install `migrate.js` lists them as waiting and applies them after a switch to multi mode.

**Take a backup first** (`scripts/backup-db.sh`, or your own `mongodump`): G3 rewrites every legacy document, and the rollback of a half-finished backfill is a restore, not a script.

| Migration | `Migration` record | What it does |
|---|---|---|
| `server/migrations/0005_tenancy_backfill_tenant_id.js` | `tenancy-002-backfill-tenant-id` (version `1.2.0`) | G3 — fills `tenantId` on documents that have none, in 10,000-document batches |
| `server/migrations/0006_tenancy_compound_indexes.js` | `tenancy-003-compound-indexes` (version `1.2.0`) | G4 — builds the `{tenantId, …}` compound indexes online, dropping nothing |
| `server/migrations/0008_tenancy_settings.js` | `tenancy-005-settings` (version `1.4.0`) | G6 — gives legacy setting rows their `scope`/`tenantId` and builds the compound unique index `{tenantId, scope, brandId, key}`, dropping nothing (see [Multi-tenant settings resolution](#multi-tenant-settings-resolution)) |
| `server/migrations/0010_tenancy_user_unique_per_tenant.js` | `tenancy-006-user-unique-per-tenant` (version `1.5.0`) | D3 — multi mode only: verify/build User identity compound uniques, then remove legacy global identity uniques; single mode defers |
| `server/migrations/0015_tenancy_user_unique_reapply.js` | `tenancy-009-user-unique-reapply` (version `1.6.0`) | Multi mode only: re-runs 0010 to drop the global User identity uniques that `scripts/platform-bootstrap.mjs` rebuilt before its `.env` load fix; idempotent, a no-op when nothing was rebuilt; single mode defers |
| `server/migrations/0021_tenancy_settings_key_not_unique.js` | `tenancy-014-settings-key-not-unique` (version `2.0.1`) | Multi mode only: on a database that predates tenancy, replaces the global unique `settings.key_1` (kept by G6) with the non-unique key index the multi-mode schema declares, once the compound unique `tenant_setting_scope_brand_key_uniq` exists (deferred while it is missing); without it a second operator could not save any setting key the first one holds. Single mode defers and keeps the global unique |

Migration `0013_tenancy_compound_indexes_refresh.js` (`tenancy-007-compound-indexes-refresh`, both modes) runs the G4 index builder again, so tenant compound indexes registered by a later release (for example the compliance decision log's) also reach an install whose G4 ran earlier; it creates missing indexes online and never drops one. Migration `0016_tenancy_compound_indexes_tournaments.js` (`tenancy-010-compound-indexes-tournaments`, both modes) runs the same builder once more for the tournament models (`Tournament`, `TournamentEntry`), whose tenant compound indexes an install that had already recorded `0013` would otherwise never get. Migration `0017_tenancy_compound_indexes_module_rounds.js` (`tenancy-011-compound-indexes-module-rounds`, both modes) does the same for `ModuleCasinoRound` (product module rounds scored by tournaments; its `tenant_module_roundId_uniq` index makes a repeated round report write nothing) and `RewardPayout` (`tenant_idempotencyKey_uniq`). Migration `0018_tenancy_compound_indexes_reward_forfeits.js` (`tenancy-012-compound-indexes-reward-forfeits`, both modes) does the same for `RewardPayout.tenant_forfeitedAt` (promotion bonuses a product module reported as forfeited, read per day by the tenant daily figures).

Installed product modules can ship their own migrations (manifest `migrationsDir`, see `docs/product/13-product-module-api.md`). `migrate.js` runs them after every CORE migration and records them as `<moduleKey>:<file>` (for example `nc:0001_nc_tenant_backfill`); `--to` bounds CORE migrations only.

**G3 — backfill (`server/src/tenancy/backfill.js`).** For each registered tenant model (plus the model-less `transactions_dedupe_archive` collection, when it exists) the runner walks the unassigned documents (`tenantId` missing or `null`) with an `_id`-ordered cursor, 10,000 at a time, and sets them to the default tenant created by G1 (`Tenant{key: 'default'}`; the run refuses to start if that document is missing). After every batch it writes a checkpoint to `Migration{name:'tenancy-002-backfill-tenant-id'}.progress[<collection>]` = `{ lastId, processed, status, updatedAt }`, so `SIGTERM`/`kill -9`/a crashed host costs at most the batch in flight: the next run resumes from `lastId` and never re-does finished collections (`status: 'completed'`). Each batch is an `updateMany` filtered on documents that are *still* unassigned, so a row written with a real tenant in the meantime is never overwritten. A collection is marked complete only after `countDocuments` of the unassigned filter returns 0, and a mismatch fails the migration instead of marking it applied. In `TENANCY_MODE=multi` the step is a no-op (writes are already scoped), and if no tenant model is registered the migration throws rather than being recorded as done.

**Repair: documents left unstamped after G3 (`server/src/tenancy/restamp.js`).** G3 never revisits a collection it recorded complete, so a document written without `tenantId` later (an old process during the upgrade, a restored dump, an import) keeps no tenant. `node server/scripts/tenancy-restamp.mjs [--dry-run]` (function `restampTenantId({ dryRun })`) stamps the default tenant on every such document of the same collections with the same unassigned filter, in one `updateMany` per collection filtered on documents that are still unassigned, and reports `unstamped`/`stamped` counts per collection. It keeps no checkpoint, is idempotent and does not touch a stamped document; it refuses in `TENANCY_MODE=multi` (exit code 2), where a document without a tenant cannot be attributed safely. In single mode the server logs one warning at start when any `users` document has no `tenantId` (`warnUnstampedUsers`).

**G4 — compound indexes (`server/src/tenancy/indexBuilder.js`).** The new indexes are **not** declared with `schema.index()`. Each model file registers them in `server/src/tenancy/indexRegistry.js`:

```js
registerTenantIndexes('User', [
  { keys: { tenantId: 1, username: 1 }, options: { unique: true, name: 'tenant_username_uniq' } },
]);
```

Names are explicit — `tenant_<field>[_<field>]_uniq` for unique indexes, `tenant_<field>[_<field>]` otherwise — and the keys must start with `tenantId`. A unique index must use `partialFilterExpression`, never `sparse`: a compound `sparse` index still indexes documents whose optional field is missing, which would reject the second such document. The migration then builds each entry with `collection.createIndex(keys, { background })` and skips one that already exists (same keys or same name), which makes it safe to re-run.

Two rules are deliberate and are not negotiable in a pull request:

- **`syncIndexes()` / `ensureIndexes()` are never called.** They drop every index the Mongoose schema does not list, which would remove unmanaged and partial indexes on production collections. Index removal is always an explicit migration step.
- **`autoIndex` is left untouched and the compound indexes stay out of the schema.** A fresh single-mode install still creates its historical unique indexes (`username`, `email`, `Transaction.idempotencyKey`, …). In multi mode the User schema omits global identity unique declarations at model definition time, so autoIndex cannot recreate them after migration 0010. Other models and indexes are unchanged; tenant compounds are built by G4 and User identity compounds are also verified/built by 0010. The plain single-field `tenantId` index does come from the field definition (`index: true`).

**User identity uniqueness (D3 / T2.1).** In single mode (including unset `TENANCY_MODE`), legacy global unique indexes remain alongside the tenant compounds; global username, email, wallet, phone, Google and Telegram uniqueness stays unchanged. The historical non-unique `palaceUserCode_1` index stays non-unique. In multi mode, username, email, walletAddress, phone, googleId, telegramId and palaceUserCode are unique **per tenant**: the same identity can register at several operators, while repeats within an operator are rejected. Identity lookups use the request's tenant context through the User model plugin (admin creation additionally uses `tenantFilter`); provider retry lookups, password reset and verification tokens follow the same scope. Optional fields use string-only partial unique indexes so absent/null values can repeat. Cross-operator compliance controls are a separate layer.

**Per-tenant seed uniqueness.** The data every new tenant receives at provisioning (VIP levels, static pages, system mail and SMS templates, the general chat room, risk rules, player segments) is unique per tenant in multi mode: `VipLevel.level`, `StaticPage.slug`, `SystemMailTemplate.event`, `SmsTemplate.key`, `ChatRoom.name`/`slug`, `RiskRule.name` and `PlayerSegment.slug` keep their global unique index only in single mode. Migration `tenancy-008-seed-unique-per-tenant` (multi mode only) builds and verifies the tenant compound uniques, then drops those single-field global uniques; without it the second tenant's provisioning fails with `E11000`.

**Required multi-mode upgrade.** Back up the database and run `node server/scripts/migrate.js` before serving multi-mode traffic. Migration `0010_tenancy_user_unique_per_tenant.js` (`tenancy-006-user-unique-per-tenant`, version `1.5.0`) first refuses duplicate identities within a tenant, builds missing User compound unique indexes and verifies their keys, uniqueness and partial filters. Only then does it discover and drop global single-field unique indexes for those seven identities by their actual names, including custom legacy names. Non-unique and unrelated indexes are preserved. An incompatible replacement definition or duplicate aborts without recording completion or dropping any global unique index; resolve the reported field/index and rerun. The migration is idempotent. In single mode it returns `{ deferred: true }` and stays pending for a later switch to multi mode. Restart processes with `TENANCY_MODE=multi` so the schema is compiled for that mode; do not switch a running process's mode. Global unqualified identity indexes are unnecessary for multi-mode lookups because the compound indexes start with `tenantId`. `scripts/platform-bootstrap.mjs` loads `.env` before it compiles any model; an older copy compiled `User` in single mode and let Mongoose rebuild the global uniques after 0010 (the same wallet or e-mail then failed with E11000 at a second tenant). `tenancy-009-user-unique-reapply` removes them again on the next `migrate.js` run.

**Currency (K14).** Money-bearing records that had no currency field gained `currency: { type: String, default: 'TRY', uppercase: true, trim: true }`: `Bet`, `CasinoRound`, `CasinoSession`, `InhousePlaySession`, `BankDepositRequest`, `CryptoDeposit`, `ReferralCommission`. `Transaction` (`'TRY'`), `SlikairPayment` (`'EUR'`), `SlikairPayout` and `ActivityEvent` already stored one and were left alone. The default is applied when a document is written; existing rows are **not** rewritten, so a legacy row keeps no `currency` field — a hydrated Mongoose document reports `'TRY'`, but `lean()` reads and aggregation pipelines over old data see the field as missing. Anything that groups ledger amounts by currency must treat missing as `TRY` until the rows are re-saved. Since 2026-12-15 the default is `USD` (`DEFAULT_CURRENCY_CODE` in `server/src/currency/registry.js`) and TRY is no longer a supported currency; rows written earlier keep the `TRY` they were stored with.

## Several app servers

Out of the box the server is one Node process (`ROLE=all`, no `REDIS_URL`): it serves HTTP and Socket.IO, runs every background job and keeps its short-lived state in memory. That stays the default and needs nothing new; an install that sets neither variable behaves exactly as before. To run more than one app server, add Redis and split the roles.

**Topology.** N `ROLE=web` processes behind the load balancer, one or two `ROLE=worker` processes (`npm run worker` in `server/`, or `node src/worker.js`), one MongoDB replica set, one Redis. Every process gets the same configuration (same `MONGODB_URI`, `REDIS_URL`, `REDIS_KEY_PREFIX`, keys and secrets); only `ROLE` (and `PORT`) differ. A second worker is a hot standby, not extra throughput: each job set runs in one process at a time.

| Variable | Values | Effect |
|---|---|---|
| `REDIS_URL` | empty / `redis://…` / `rediss://…` | Empty: state in memory (one web process only). Set: see "What lives in Redis". A process that cannot reach Redis within `REDIS_CONNECT_TIMEOUT_MS` (default `10000`) at start-up exits; after start-up the client reconnects on its own. |
| `REDIS_KEY_PREFIX` | default `vip90:` | Prefix of every key and channel; give staging and production different prefixes if they share a Redis. |
| `ROLE` | `all` (default), `web`, `worker` | `web`: HTTP + sockets, no jobs and no seeding. `worker`: jobs, no public port. `all`: both. Anything else stops the start. |
| `PLATFORM_JOBS` | `on` (default) / `off` | Whether this jobs process competes for the platform schedulers (below). `off` on a worker kept for the product modules' jobs. |
| `JOB_LEASE_TTL_MS`, `JOB_LEASE_RENEW_MS`, `JOB_LEASE_MARGIN_MS` | defaults `30000`, `5000`, `10000` | Timing of the platform scheduler lease. `RENEW_MS` must be below `TTL_MS - MARGIN_MS`; an invalid combination is logged and the defaults are used. |
| `SHUTDOWN_HOOK_TIMEOUT_MS` | default `5000` (at most `60000`) | How long a graceful shutdown (SIGTERM, SIGINT) waits for the product modules' shutdown hooks (for example the in-house add-on releasing its round leases). A hook still running then is logged and shutdown goes on; its lease lapses after `JOB_LEASE_TTL_MS`. |
| `WORKER_HEALTH_PORT`, `WORKER_HEALTH_HOST` | port / default `127.0.0.1` | `ROLE=worker` only: `GET /healthz` → JSON (`role`, `process`, `mongo`, `sharedState`, `platformSchedulers`: `held` / `standby` / `off`), `200`, or `503` while MongoDB is down. Empty port: no endpoint. |

`ROLE=web|worker` without `REDIS_URL` logs a warning: sockets, OAuth/2FA state and rate limits are then per process, which is only right for a single web process.

**What lives in Redis** (with `REDIS_URL`, `server/src/scale/`): Socket.IO broadcasts (`@socket.io/redis-adapter`, so an emit on any process, a worker's included, reaches the clients of every web process; the online-player count stays per instance, `io.local`); OAuth `state` values (10 min, with the tenant that issued them: a state is consumed once, on any instance, and only by its own tenant); the player and staff 2FA challenge's single-use mark, failed-attempt count and in-flight lock; the rate-limit counters of every limiter (a Redis outage lets requests through rather than failing them); the token-version and staff-version invalidations (pub/sub on `auth:token-version:invalidate` / `auth:staff-version:invalidate`; each process still caches versions for 30 s, and a token newer than the cached version forces a re-read); and the per-session locks of installed modules. Wallet sign-in messages are already stored in MongoDB per tenant and need no Redis. The keys are short-lived; Redis needs no persistence or backup. If Redis restarts: signed-in players stay signed in, sign-ins and 2FA prompts in progress restart, rate-limit windows reset. Per-tenant values carry the tenant in the key or the value; the store itself is not tenant-aware.

**Sticky sessions.** Socket.IO's HTTP long-polling transport needs every request of one connection to reach the same instance. Either make the balancer sticky (for example nginx `ip_hash` or a cookie) or serve websockets only. HTTP API calls need no stickiness.

**Background jobs and leases.** Platform schedulers run in one process at a time under a lease in MongoDB (`jobleases`, `server/src/scale/jobLease.js`): one conditional update takes a free or lapsed lease on MongoDB's clock (`$$NOW`) and bumps its `epoch` (the fencing token); the holder renews it every `JOB_LEASE_RENEW_MS`, and stops at the latest `JOB_LEASE_TTL_MS - JOB_LEASE_MARGIN_MS` after its last successful renewal (measured on its own monotonic clock), before another process can take over; a clean stop releases it at once.

- **Platform schedulers**, one lease `platform:schedulers`: event cleanup, bonus expiry, tournaments, stale game-session close, KYC expiry, crypto withdrawal reconciliation, tenant daily stats, scheduled e-mail and SMS, the wallet-callback retry worker, status transitions, the odds syncs, the demo jobs, the monitor and the reconciliation. These have no stop of their own, so a process that **loses** this lease raises a CRITICAL `job_lease_lost` alert and exits with code 1; the service manager restarts it as a standby.
- The lease is used only when the deployment can have several processes (`ROLE` other than `all`, or `REDIS_URL` set). A single `ROLE=all` install without Redis runs the schedulers directly, as before.
- **Product modules' jobs** start through the module's `jobs` hook only where jobs run (`ROLE=all|worker`); a module with several job sets leases them itself (the NC module leases each tenant's job set with the same algorithm).
- A lease with no holder for 2 minutes raises a CRITICAL `job_lease_orphaned` alert (no process runs the schedulers: start a worker or check `PLATFORM_JOBS`). Every process watches `platform:` leases and those of each namespace a product module registered (`registerLeaseNamespace` in `server/src/scale/jobLease.js`; the in-house add-on registers `inhouse:rounds:`, so a Crash or Roulette lease nobody holds alerts too: no web process with the add-on is up). In MongoDB: `db.jobleases.find()`; a row whose `expiresAt` is in the past has no holder and needs no cleanup.
- Seeding (default games, settings, demo data) runs only in `all` and `worker` processes.

Logs: `[scale] role <role>, shared state <memory|redis>, platform schedulers <direct|leased>, process <host>:<pid>:<id>`, `[job-lease] platform:schedulers: … holds the lease (epoch N)` / `… lost the lease`. A load test for this setup (staging only) is in `tests/load/`.

**In-house Crash and Roulette tables.** With `REDIS_URL` set, the web processes that have the in-house add-on compete for one lease per game in the same `jobleases` collection (`inhouse:rounds:crash`, `inhouse:rounds:roulette`, `JOB_LEASE_*` timing); only the holder runs the shared round loops. Its broadcasts reach every process's players through the Redis adapter, and a player connected to another process has their bets and cash-outs forwarded to the holder, so every player of an operator sees the same round. On a graceful shutdown the holder releases its leases through CORE's shutdown hooks (`SHUTDOWN_HOOK_TIMEOUT_MS`), so another web process takes over on its next renew tick instead of after `JOB_LEASE_TTL_MS`. Bets are fenced by the lease: the holder checks its lease epoch in MongoDB before it accepts a bet (before the debit) and before it settles one, so a process that lost the lease without noticing yet refuses with `ROUND_LEASE_STALE` and moves no money. When the holder stops or loses the lease, another web process takes over and starts the tables again: the round in play is abandoned as on a restart (open custodial bets are refunded by the add-on's open-round sweeper), and bets are refused with `BET_REJECTED` until a holder is back (at most `JOB_LEASE_TTL_MS` after a crash). Without `REDIS_URL` nothing changes. Log: `[job-lease] inhouse:rounds:crash: … holds the lease`.

**Known limits.** Live casino streams, provider proxy sessions and the chat's in-process state stay per process. Keep those add-ons on one web process until they are moved.

## Multi-tenant settings resolution

Every setting and credential store (email, Slikair, Google, KYC/Sumsub, SMS, crypto, referral, betting display, branding, theme, modules, SEO, pages, games, currency, support, locale, timezone, ops alerts) reads the `Setting` collection through one shared resolver (`server/src/config/secretSettingsStore.js`). İP-4 scoped the collection so that each operator's rows are their own; this section is the operator-facing summary, [01](01-kurulum.md) and [05](05-api-referansi.md) cover installation and the API.

**Where a value comes from.** For every field the resolver checks, in order: the **brand** row (`scope: 'brand'`, the tenant plus that brand) → the **tenant** row (`scope: 'tenant'`, that tenant) → the **platform** row (`scope: 'platform'`, `tenantId: null`) → the legacy row without a scope → the field's `.env` value (single mode and platform fields only) → the field's default. Platform-wide keys — Telegram alert bot/chat, `alert.*`, `platform.*`, `ALERT_WEBHOOK_URL`, `ALERT_EMAIL_TO`, odds-feed key, licence key, AI key, Sentry DSN, Turnstile keys, `demoData.live.config` — are meant to live on platform rows and are the only ones allowed to fall back to `.env` in multi mode. Saved secrets are always encrypted (`enc:v1:`, AES-256-GCM); the admin view shows them masked and reports each field's `source` (`db` / `env` / `default` / `unset`).

**Cache isolation.** Values are cached in the process for 30 seconds **per tenant and brand** (`tenantId:brandId`). Saving a store's settings clears only that tenant/brand's entry, so Tenant A's change never reaches Tenant B, even under concurrent requests.

**What single mode does.** `TENANCY_MODE=single` resolves every store to exactly the value it resolved before İP-4: the default tenant's rows are read (legacy unscoped rows stay visible), a missing value still falls back to `.env`, and saving from the panel still updates the same row. No action is needed for existing installs.

**What multi mode does.** `TENANCY_MODE=multi` never falls back to `.env` for a tenant's credentials or settings: an unset field resolves to its default (empty for credentials) and is reported as `source: 'unset'`. A tenant therefore has to enter its own SMTP, Slikair, Twilio, Google, Sumsub and crypto credentials in the panel; the server's `.env` values are not shared.

**Site base URL and CORS (İP-4).** In multi mode links, redirects and callback targets (`getTenantBaseUrl`) and the platform CORS allowlist (`server/src/tenancy/corsDomains.js`) both come from the `Domain` collection:

- The base URL is the tenant's **primary, verified** `Domain` (`isPrimary: true`, a brand primary first, then the tenant's); `localhost`/`127.0.0.1` hosts get `http://`, every other host `https://`. **Without such a record the call throws `TenantScopeError`** instead of producing a `localhost` link — verify a domain before a tenant goes live, or its verification, password-reset, OAuth, Slikair and help links fail.
- The CORS list is every **verified** domain host, each expanded with its `www` ↔ apex twin, plus `http://` for local hosts, plus the platform host (`PLATFORM_HOST`, as configured, without `www` expansion) so the Platform Owner console's own scripts and requests are accepted; `GAME_HOST_URL` and `RAILWAY_PUBLIC_DOMAIN` are added in both modes, and a new domain is visible after at most 30 seconds of in-process cache.
- Operator origins (`Operator.allowedOrigins`) still grant access only to `/api/provider/v1/*` and Socket.IO.
- Single mode keeps the historical behaviour: base URL from the first `CLIENT_URL` entry (the `Domain` collection is not consulted) and the `CLIENT_URL` / `GAME_HOST_URL` / Railway CORS list.

**The `Setting` collection (G6).** `key` stays **globally unique in single mode** — a fresh single install still gets the historical `key_1` unique index, exactly as before. A multi-mode install never creates that index (the same key exists once per tenant) and relies on the compound unique index `{tenantId, scope, brandId, key}` (`tenant_setting_scope_brand_key_uniq`), which is registered in `server/src/tenancy/indexRegistry.js` and built by the `tenancy-005-settings` migration. Migration `0008` gives every legacy row a scope (platform keys as above, everything else as the default tenant's) and builds the compound index without dropping anything; it is idempotent and runs through `node server/scripts/migrate.js` after a backup, like G3/G4. On a database that predates tenancy and then switches to multi mode, `tenancy-014-settings-key-not-unique` removes the old global `key_1` unique once the compound exists. `syncIndexes()` / `ensureIndexes()` are still never called.

## Tenant scoping of money and admin paths (İP-5)

İP-5 closes the IDOR and data-leak gaps of the multi-tenant design (spec §3 #4 and #6 and #13, §9 G-2 and G-3) on every money and management endpoint. Nothing here needs action on a `TENANCY_MODE=single` install: it keeps running exactly as before.

**`:id` lookups answer 404 across tenants (G-3).** Bank deposits, crypto withdrawal approvals, Slikair payouts, balance adjustments, KYC review, user management, promotions, player segments, chat rooms and moderation, support tickets, brands and domains, static pages, SMS/e-mail templates, reconciliation jobs, events and bets all look a record up through `tenantFilter(req, { _id })` / `scopeTenantId(req)` (`server/src/tenancy/tenantFilter.js`). In `multi` mode the query always carries the request tenant, so an id belonging to another tenant answers the same `404 NOT_FOUND` (or the endpoint's own 404 code) as an id that does not exist: never `403`, and no field of the record is returned. In `single` mode the filter is returned unchanged, so a record the G3 backfill has not stamped yet is still visible. Slikair payouts additionally verify that the player `userId` belongs to the request tenant before any balance is debited, and `sendTip` rejects a tip between players of two tenants (or into another tenant's room) with `404 RECIPIENT_NOT_FOUND` before any debit or credit.

**Platform staff are read-only on tenant routes (K23).** With `requireStaff`, a platform-scoped token may use only `GET`, `HEAD` and `OPTIONS` on a tenant route; `POST`, `PATCH` and `DELETE` answer `403 PLATFORM_READ_ONLY` and write an `AuditLog` row (actor, tenant, route, method). Tenant staff are unaffected. Manual event settlement is platform-only in multi mode (`403 PLATFORM_ONLY`).

**Default enforcement in single mode (G7).** The `tenantScoped` plugin reads the G3 record `tenancy-002-backfill-tenant-id`. When every collection in its `progress` map is `completed`, the single-mode default of `TENANCY_ENFORCEMENT` becomes `log`: queries inside a tenant context get `{ tenantId }`, unscoped queries are counted (`getScopeViolationStats()`) and logged as warnings, but nothing throws. The warnings are rate-limited to at most one line per model and operation per minute, so an upgraded install may print a few of them while the remaining unscoped call sites are fixed; set `TENANCY_ENFORCEMENT=off` to silence them entirely. An explicit `TENANCY_ENFORCEMENT` value always wins, and a install whose backfill is not recorded complete stays `off`.

**Legacy rows without `tenantId` (single mode).** Inside a tenant context a `tenantId` filter must name the current tenant; any other value is `500 TENANT_SCOPE` (`cross_tenant`) whenever enforcement is not `off`. In single mode one exception exists: a filter of exactly `tenantId: { $in: [<current tenant>, null] }` (either order) is accepted as same-tenant and left as written, so it also matches rows that carry no `tenantId` (accounts the backfill did not stamp). Extra values, duplicates, other operators or another tenant's id are still rejected, and in multi mode this filter is rejected like any other cross-tenant filter. Queries without a `tenantId` filter are still narrowed to the current tenant, so a follow-up update by `_id` alone does not reach such a row. Source: `server/src/tenancy/tenantScoped.js`.

**`TenantDailyStat` partner metrics (§4.3.6).** `server/src/services/tenantDailyStat.js` fills one `TenantDailyStat` row per tenant, brand, day and currency with casino turnover and GGR, realized sports GGR, bonus cost, deposits, withdrawals and player counts (active, new, depositors, FTD). The aggregation runs as platform work (`runAsPlatform`) and leaves out bot (`isBot`), seed (`isSeed`) and demo (`DEMO_*`) activity. The partner view (`getPartnerDailyMetrics`) reads only this collection, renders fewer than five active players as `"<5"` (small-cell suppression) and exposes no player identifiers or contact data. Installed product modules can report their own daily figures through the manifest `financeSources` hook; the same aggregation stores them separately in `TenantModuleDailyStat`, keyed by source, and leaves `TenantDailyStat` unchanged (`docs/product/13-product-module-api.md`).

**CI lint (`npm run lint:tenancy`).** `scripts/lint-tenancy.mjs` runs on every pull request. It fails when `runAsPlatform` appears outside its allow-list (settlement loops, `TenantDailyStat` aggregation, ledger deduplication, provisioning, start-up migrations and tests), and when a controller in `server/src/controllers` calls `findById` / `findByIdAndUpdate` / `findByIdAndDelete` with a `req.params` value instead of `tenantFilter`.

## Multi-tenant jobs and sockets (İP-7)

İP-7 runs every scheduled job once per tenant, moves all Socket.IO traffic to per-tenant rooms and keys the in-process caches by tenant. A `TENANCY_MODE=single` install needs no action: with the default tenant in place every room and cache key is that tenant's, which is the same behaviour as before; before G1 has created the default tenant, the legacy room names (`role:admin`, `room:<roomId>`), the global clients broadcast and the `g:` cache prefix stay exactly as they were.

**`TENANCY_MODE` / `TENANCY_ENFORCEMENT` and jobs/sockets.** Jobs and socket packet callbacks run inside `runWithTenant`, so the `tenantScoped` plugin and `admin:activity:read` checks see the tenant of the job or socket. `TENANCY_ENFORCEMENT=log` only logs; the campaign audience filters below always carry the tenant explicitly, so an SMS/e-mail campaign never resolves another tenant's segment even in `log` mode. In `multi` mode an unscoped room or cache key is a `TenantScopeError`, never a shared one.

**`INTERNAL_API_TOKEN`.** The demo bot scheduler calls the server's own in-house endpoint over loopback with `X-Internal-Tenant` (and `X-Internal-Token` when the variable is set). `server/src/middleware/internalTenant.js` honours that header only from a loopback address (`127.0.0.1`, `::1`) **and** with a token that equals `INTERNAL_API_TOKEN` in constant time; it is mounted immediately before host resolution, so the header wins over the `Host` lookup. When the variable is unset the middleware does nothing and the header is ignored. Bots never start in `multi`, but set the variable anyway when the internal endpoint is reachable from loopback: behind a reverse proxy on the same host every request arrives from loopback, so the token — not the address — is the real trust boundary. An unknown or non-active tenant id answers `404 TENANT_NOT_FOUND`.

**Room naming.** Every tenant-wide socket event goes through `server/src/socket/publish.js`; the rooms are `t:<tenantId>:admin`, `t:<tenantId>:clients`, `t:<tenantId>:chat:<roomId>` and `t:<tenantId>:live:<gameId>`. `user:<id>` and `event:<id>` stay global (user ids are unique, events are catalog data) and their membership stays token-checked. A socket's tenant comes from the handshake `Host` (a verified `Domain`; single mode: the default tenant); `subscribe:admin` admits only a token for that tenant whose `admin:activity:read` permission holds in tenant scope, plus the existing admin IP allowlist. `io.emit(` and the literal `role:admin` room are banned in `server/src` by `npm run lint:tenant-sockets` (`scripts/lint-tenant-sockets.mjs`), which CI runs on every pull request.

**Jobs.** `bonusExpiry`, `kycExpiry`, `cryptoWithdrawalReconcile`, `closeStaleGameSessions` and the scheduled e-mail/SMS senders iterate the **active** tenants sequentially through `forEachTenant`: each tenant gets its own context, a suspended or closed tenant is skipped, and one tenant's failure is recorded and does not stop the next. The event cleanup job (`server/src/jobs/cleanup.js`) is the only platform-scoped job: it archives finished events, finishes stale/far-future `upcoming` events and deletes old cancelled events on the shared `Event` catalog, so it runs once as `runAsPlatform('event-cleanup')` and is not part of the tenant loop.

**Caches.** Mail template lookups and the popular-games list are cached per tenant (`cacheKey(prefix)` → `t:<tenantId>:<prefix>`, or `g:<prefix>` only in single mode without a default tenant); a change made by one tenant never appears in another tenant's cache.

## Panel-managed settings

These settings are **not** in `.env` but stored in the database (`Setting` collection — `key`/`value` pairs plus the `scope`, `tenantId` and `brandId` that say who they belong to, see [Multi-tenant settings resolution](#multi-tenant-settings-resolution)) and can be changed instantly from the admin panel — no server restart needed (most values propagate with a 30-second cache delay, instantly when `invalidate*()` functions are called). Where each lives in the menu (as of 2026-10-08):

- **Settings** (`/admin/platform`, tabs **General · Modules · Currencies · Jurisdictions · Brands · SEO**)
  - *General*: **Region & Currency** (display currency, operator timezone, default visitor language), **Panel Language**, **Alert Channels** (Telegram bot token/chat id, webhook URL, alert email — `GET/PUT /admin/settings/alerts`).
  - *Modules*: on/off switch and **connection settings** of every module (see below), plus the always-on **Email Gateway** card at the end of the list (email provider settings — Mailtrap Email API or SMTP — and the gateway switch in its header).
  - *Currencies*, *Jurisdictions*, *Brands*: managers for the multi-currency, multi-jurisdiction and multi-brand subsystems (see [09](09-bilinen-kisitlar.md) for the brand isolation limit).
  - *SEO*: titles, meta tags, canonical, verification codes, GA4/GTM/Pixel ids; also serves `/robots.txt` and `/sitemap.xml`. Details: [`docs/seo-settings.md`](../seo-settings.md).
- **Personalization** (`/admin/personalization`, tabs Theme · Branding · Homepage Slider · Static Pages)
  - *Theme tokens* (`theme.<id>` keys) — primary color, accent color, and related visual values. Injected to the client via `GET /api/theme`. There are **3 ready-made presets** (`neon-cyan`, `emerald-gold`, `crimson-purple`). Source: `server/src/theme/index.js`, `presets.js`.
  - *Branding* (`branding.<id>` keys) — site name, logo, favicon, font family/file. Source: `server/src/branding/index.js`.
  - *Homepage Slider* — banner texts and images, plus the **section order** of the landing page (`/`, `page.home` key): promo slider, live matches, popular casino games, featured (upcoming) matches, tournaments and our own games. A section left out of the order is not shown (the editor also saves it in `hiddenSections`, so a section added in a later release is not mistaken for a hidden one and appears at its default position). The tournaments row shows up to 3 cards, running tournaments first and then upcoming ones, and is not shown when there are none; new provider games close the page and follow the casino games entry. Sports sections also disappear when the Betting module is off, provider game sections when Casino Content is off. The casino page (`/casino`) uses the slider and own-games entries of the same order.
  - *Static Pages* — form-based editor (no drag-and-drop editor).
- **Products** group (business settings of each product; connection settings are in Settings → Modules):
  - **Casino Provider** (`/admin/igames`; tabs Overview · Popular games · **Bonus & Freeround** · Showcase) — popular games, aggregator bonus calls and freerounds (`CasinoPromoGrant` records).
  - **In-house Games** (`/admin/game-settings`) — per-game house edge/payout factor, min/max bet, timing, active switch, and the *allowed games* list. Each change is logged to the `changeLog` field with who/when/old-new value. Source: `server/src/models/GameSettings.js`, `server/src/services/gameSettings.js`. The 15 games themselves come with the In-house Games add-on; the King of Money slot only exposes the bet range and the active switch.
  - **Sportsbook** (`/admin/events`; tabs Active · Archived · **Categories**) — events, settlement, and which sport categories are enabled.
- **Wallet** (`/admin/wallet`, top-level menu entry; tabs Bank · Crypto · Slikair) — approvals and payment records.
- **Communication** (`/admin/communications`, menu group *Engagement*) — email and SMS templates, campaigns, automations, segments, delivery logs and test sends. The old `/admin/mail-templates` and `/admin/sms-templates` routes redirect here. Provider credentials are not on this page; they are in **Settings → Modules** (Email Gateway, SMS Gateway).
- **Module status** (`module.<id>.enabled` keys) — enable/disable from **Settings → Modules** (`client/src/pages/admin/Modules.jsx`); `PATCH /admin/modules/:id` applies instantly. A disabled module's pages are gracefully hidden from visitors with the `ModuleGate` component, the core platform is unaffected. A module must also be licensed — if `LICENSE_SERVER_URL`/`LICENSE_KEY` is not defined, all are automatically considered licensed. Module list (`server/src/modules/registry.js`): `betting`, `casino-content`, `inhouse-games`, `crypto-payment`, `slikair-payment`, `kyc-verification`, `sms-gateway`. See [03 — Module System](03-modul-sistemi.md).
- **VIP levels** — level threshold (XP), cashback percentage, one-time reward, color/icon (`/admin/vip`, `/admin/vip-levels` endpoints). Source: `server/src/models/VipLevel.js`.
- **Fake winners pool** ("Last Winners" simulation) — pool size range, win amount range, trigger frequency range, whether casino wins are included, configurable via `/admin/fake-winners` endpoints. This contains **no real users, bets, or balance changes** — it only publishes the same `winners:new` socket event as real winners. Casino wins are only shown when the relevant module (`casino-content`) is enabled. Source: `server/src/services/fakeWinners.js`. The settings live on the **Bots** page (menu group *Demo & Simulation*).

Game Tasks (`/admin/game-tasks`) still exists as a route but is no longer in the admin menu.

## Currency

There is a **single active display currency** across the site (not a per-user multi-currency wallet — `User.balance` is a single `Number` field). It can be selected from `USD` (the default) and `EUR` under **Settings → General → Region & Currency** (`currency.code` key in the `Setting` collection); the selection changes the symbol and locale formatting (`$`/`en-US`, `€`/`de-DE`) and does **not** convert amounts. The public `GET /api/currency` endpoint returns the active currency and supported list. A stored `currency.code` that is no longer supported (such as `TRY`, removed on 2026-12-15) falls back to USD. The separate **Currencies** tab manages exchange-rate records for the multi-currency subsystem (`/admin/currencies`). Source: `server/src/currency/registry.js`, `server/src/currency/index.js`, `server/src/routes/currency.js`.

## Multi-language support (i18n)

Eight dictionary files under `client/src/i18n/dictionaries/`: `tr` (default language, `DEFAULT_LOCALE = 'tr'`, also the fallback — a key not in `tr` can't be found in any language), `en`, `ko`, `th`, `es`, `ja`, `pt`, `de`. Each has the same ~2,790 keys (as of 2026-10-08; only the SMS and Communication keys have a dedicated parity test). Only `tr` ships in the main bundle; each other language is a separate chunk (~50 KB compressed) that loads when it is first used. A returning visitor's stored language loads before the first render, so the page never flashes Turkish. To add a new language: add a file under `dictionaries/`, then add it to `LOCALES` and `LOADERS` in `client/src/i18n/index.js`.

The language switcher (`LanguageSwitcher`) is in the global navigation bar, so it is accessible from everywhere on the site; the default language for new visitors is set in **Settings → General → Region & Currency**. `tr` and `en` are complete. In the other six languages the player-facing screens are translated; in the admin panel roughly 470–560 strings per language (largest groups: Reconciliation, Demo Data, KYC review, Agents) are still English (as of 2026-10-08). Pages that do not use the dictionary: the static company/legal pages (`pages/company/*`, `pages/legal/*`), whose content comes from the static-page editor.

## Casino provider

The casino game catalog comes through a provider selected with the `CASINO_AGGREGATOR` environment variable (default: `igames`). Today only the Igames adapter exists (it is part of the paid Casino Content add-on, `server/src/premium/igames/igamesAdapter.js`); adding a second provider (Evolution, Pragmatic, a licensed aggregator) is writing a new adapter and registering it in `server/src/services/casinoAggregators/registry.js` — existing route/control code doesn't change.
