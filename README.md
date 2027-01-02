![VIP90.bet](https://img.shields.io/badge/VIP90.bet-iGaming%20Platform-1a2332?style=for-the-badge)
![Version](https://img.shields.io/badge/version-3.0.0-6366f1?style=flat-square)
![Node](https://img.shields.io/badge/node-22-339933?style=flat-square&logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/react-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![MongoDB](https://img.shields.io/badge/mongodb-7%20(replica%20set)-47A248?style=flat-square&logo=mongodb&logoColor=white)
![License](https://img.shields.io/badge/license-AGPL--3.0%20%2B%20commercial%20add--ons-blue?style=flat-square)

[![Try the free signup demo](https://img.shields.io/badge/free_signup_demo-app.VIP90.bet-6366f1?style=for-the-badge)](https://app.VIP90.bet?utm_source=github&utm_medium=referral&utm_content=readme_hero&utm_campaign=vip90b2b_p1)
[![Product site](https://img.shields.io/badge/product_site-VIP90.bet-1a2332?style=for-the-badge)](https://vip90.bet)

# VIP90.bet

**English** · [Türkçe](README.tr.md)

<p align="center">
  <img src="assets/readme/hero.jpg" alt="VIP90.bet — admin panel, sportsbook, casino lobby and a provably-fair in-house game in one product" width="100%">
</p>

**Self-hosted full-stack betting and casino platform with sportsbook,
live betting, casino, wallet, bonuses, affiliate and admin management.**

An online casino and sports betting platform that runs on your own
infrastructure under your own brand. The **core platform** (accounts, wallet,
bonus/wagering, KYC, risk, admin panel) is the base product and runs on its
own. **In-house Games (15 games), Sports Betting and Casino Content are
separate paid add-ons** that plug into the core: one codebase, one admin
panel. **Live Casino** (live dealer tables) is a planned future update and is
not part of this release.

Many "casino scripts" sell an empty shell wrapped in demo data that breaks the
moment you try to go live. VIP90.bet's core is the opposite: the wallet ledger,
bonus/wagering engine, risk and compliance tools, theme editor, live chat and
referral commissions are real and tested. We do not hide what is not mature
yet; see the [Roadmap](#roadmap) and [Known Limitations](docs/product/09-bilinen-kisitlar.md).

---

## Multi-operator platform (1.1.0–1.2.0)

Version 1.1.0 adds one central installation for multiple independent operators. Each operator has isolated data, its own domain, callbacks and branding; Platform Owners use a dedicated console, while partners operate within assigned capabilities. Version 1.2.0 adds provider fee schedules that feed daily NGR data, capacity measurement for scale thresholds, and a PWA manifest whose install name follows the requesting operator. Existing single-operator installations keep working; read the "Breaking changes" notes in the CHANGELOG before upgrading. See [the multi-operator guide](docs/product/12-cok-operator.md).

## Contents

- [Highlights](#highlights)
- [Multi-operator platform (1.1.0–1.2.0)](#multi-operator-platform-110120)
- [Screenshots](#screenshots)
- [What's Included](#whats-included)
- [Try it](#try-it)
- [Module System](#module-system)
- [Architecture and Tech Stack](#architecture-and-tech-stack)
- [Quick Start](#quick-start)
- [Security](#security)
- [Documentation](#documentation)
- [Roadmap](#roadmap)
- [Licensing](#licensing)
- [Legal notice](#legal-notice)

---

## Highlights

| | |
|---|---|
| 🛠️ **Full admin panel (core)** | Users, roles/permissions, analytics with live KPIs and revenue charts, theme/brand editor, static page and homepage slider editors, module switches, wallet (bank/crypto/Slikair), help desk, player segmentation, risk/compliance, system health monitoring |
| 🏢 **Multi-operator operations (1.1.0–1.2.0)** | Isolated operators and verified domains, Platform Owner console, partner portal and scoped grants; NGR/statement billing, provider fee schedules, and measured socket/event-loop/CPU scale signals |
| 💰 **End-to-end crypto payments (module)** | USDT-TRC20: HD-wallet deposit tracking, automatic or approved withdrawals from a hot wallet, transaction history in the admin panel, Web3 login with a wallet signature |
| 💳 **Slikair payment gateway (module)** | Card and alternative-method deposits; refund and chargeback notices are verified and reversed on the balance, a chargeback puts the account under risk review; verified with sandbox credentials only, going live requires Slikair KYB |
| 🪪 **Two KYC options (module)** | Local document review (admin approve/reject queue) or automated verification with Sumsub, selectable in the panel |
| 👑 **VIP and real-time cashback** | Default 5-level VIP programme (Bronze–Diamond, editable in the panel); level-based cashback is credited right after each settled bet or round |
| 🏆 **Tournaments (core)** | Casino and sports tournaments with a prize pool that grows with every entry (guaranteed amount, entry-fee share, per-entry boost, optional cap); scored by amount staked, amount won or winning odds; live leaderboard, countdowns, a landing-page row (sports tournaments need the Betting add-on); prizes paid in one click from the admin panel, refunds on cancel; demo mode with simulated players |
| 🌍 **Multi-language and PWA** | 8 language dictionaries (player screens translated in all 8; the admin panel is complete in English and Turkish, partly English in the other six) with a global language switcher, installable Progressive Web App, iOS Capacitor shell |
| 🧩 **Modular licensing** | The core is always on; Betting / Casino Content / In-house Games / Crypto Payment / Slikair / KYC / SMS Gateway are managed in the panel; the first three are separate paid add-ons |
| ✉️ **Email and SMS communication** | Event-triggered system emails and SMS, scheduled campaigns, segment targeting and delivery logs on a single **Communication** page; Mailtrap Email API or any SMTP provider for email, Twilio for SMS |
| 💱 **Currency, brand and jurisdiction managers** | Currencies / Brands / Jurisdictions tabs under Settings; the site runs with one display currency and brand data isolation is not enforced ([Known Limitations](docs/product/09-bilinen-kisitlar.md)) |
| 🚀 **Setup wizard** | After `docker compose up -d`, open `/install` in the browser (English/Turkish) for the first admin account and site settings; a `.env` (JWT keys, database) is needed beforehand for the server to start |
| 🎰 **15 in-house games (paid add-on)** | Crash, Mines, Plinko, Dice, Limbo, Crazy Wheel, Hi-Lo, Keno, Blackjack, Roulette, Baccarat, Video Poker, Dragon Tiger, Coin Flip and the King of Money slot; all HMAC-SHA256 **provably fair**, house edge adjustable per game in the panel (Crazy Wheel's and the slot's math is sealed) |
| ⚽ **Sports and live betting (paid add-on)** | 30 sport definitions, live odds feed, single/combo bet slip, automatic settlement |
| 🃏 **Casino Content (paid add-on)** | Slots and table games through an aggregator integration (one iGaming content provider adapter today) |

## Screenshots

Real screens from a running instance (demo data, no mockups). The admin panel
and the player lobby are core; the sportsbook and the in-house game come from
the paid add-ons.

| | |
|---|---|
| **Admin — revenue dashboard**<br>Live KPIs, GGR trend, revenue split, online counter | **Sportsbook — pre-match odds**<br>1X2 and over/under markets, event counts |
| <img src="assets/readme/admin.jpg" alt="Admin panel revenue dashboard with live KPIs and GGR charts" width="470"> | <img src="assets/readme/sports.jpg" alt="Sportsbook odds list" width="470"> |
| **Player lobby**<br>Provider row, game grid, live winners, promotions | **In-house Mines**<br>Provably-fair round with live multiplier |
| <img src="assets/readme/lobby.jpg" alt="Player casino lobby with providers and game grid" width="470"> | <img src="assets/readme/mines.jpg" alt="Mines game with provably-fair badge" width="470"> |

## What's Included

### 🧱 Core platform

- **Multi-operator layer (1.1.0–1.2.0):** central Platform Owner console, per-tenant host/brand/callback attribution and isolation, partner capabilities and limited grants, NGR commission definitions, provider fee schedules and CSV statements. The capacity sampler records scale signals; the PWA install name uses the operator’s branding. Single-operator installs keep working; see the [multi-operator guide](docs/product/12-cok-operator.md).

- Accounts, email verification, password reset; email/password, Google and
  Telegram login, and registration/login with a **Web3 wallet signature**.
- Wallet ledger (atomic, idempotent), crypto (USDT-TRC20) and card payments,
  bonus/wagering engine, VIP programme, referral commissions.
- Admin: roles/permissions (RBAC), TOTP 2FA, audit log, risk engine and
  rules, reconciliation framework, responsible gaming controls, player
  segmentation, agent (reseller) system, support tickets, moderated live
  chat.
- Theme/brand/SEO settings, static pages, multi-language interface.
- Communication: editable system email and SMS templates, scheduled
  campaigns and automations, delivery logs (email via Mailtrap or SMTP, SMS via
  Twilio).

### 💳 Payment and KYC modules (included with the core)

- **USDT-TRC20** crypto payments: HD-wallet deposit tracking, withdrawals
  from a hot wallet.
- **Slikair** card/alternative payment gateway (sandbox; live use requires
  KYB): verified refunds and chargebacks reverse the deposit on the balance,
  a chargeback puts the account under risk review and feeds verified chargeback
  data into NGR.

### 📊 Billing, NGR and partners

- Platform Owners configure operator fee plans, versioned NGR definitions and provider fee schedules. A tenant-specific provider schedule overrides the platform default; a losing provider day produces no percentage fee. Draft partner statements can be reviewed, issued, adjusted, voided and exported as CSV.
- Partner portal metrics are aggregated daily, contain no player identities and suppress active-player counts below five. Partner grants are time-limited, scoped and audited.
- **KYC**: local document review (approve/reject queue) or the **Sumsub**
  integration, one of them selected in the panel.

### 🎰 15 In-House Games (paid add-on)

A game library you own, with no third-party contract required:

**Crash · Mines · Plinko · Dice · Limbo · Crazy Wheel · Hi-Lo · Keno ·
Blackjack · Roulette · Baccarat · Video Poker · Dragon Tiger · Coin Flip ·
King of Money**

- Every round comes from an HMAC-SHA256 derivation of a `serverSeed` that is
  committed (its hash published) **before** the round, combined with a
  player-changeable `clientSeed` and a `nonce` that increases each round
  (**provably fair**). The **Fairness** panel on each game rotates the seed,
  reveals the previous one and recomputes past rounds in the browser without
  trusting the server.
- House edge and bet limits are set per game in the admin panel
  (**Products → In-house Games**): not a single abstract "RTP" field, but the
  variables that actually make up each game's maths. The King of Money slot
  is the exception: its maths is sealed and measured by simulation, so only its
  bet range and on/off switch are adjustable.
- The game front end (`game-host`) is a separate application hosted on its
  own; the engine runs inside the main server process.

### ⚽ Sports Betting and Live Betting (paid add-on)

- League/country hierarchy for 30 sport definitions (football, basketball,
  tennis, ice hockey, boxing, rugby, cricket, motorsport, chess and more);
  which categories are shown is chosen under **Products → Sportsbook →
  Categories**.
- Live and upcoming events in separate feeds; per-market odds tables on the
  event page.
- Single and combo bet slip, automatic settlement engine: once an event is
  settled, the balance is credited in one atomic transaction.
- Odds data comes from the hosted VIP90 odds feed (`https://feed.vip90.bet`);
  the platform connects with an API key created in the developer portal
  (`https://developers.vip90.bet`).

### 🃏 Casino Content (paid add-on)

- Standard aggregator connector that brings a slot and table game catalogue
  into the platform. There is one iGaming content provider adapter today; a
  second provider is added by writing another adapter.
- Provider filters, favourites, recently played, search; popular games and
  bonus/freeround management in the admin panel (**Products → Casino
  Provider**).
- Live dealer **Live Casino is a planned future update**; there is no code
  for it in this release.

### 🎉 Community and retention

- Moderated live chat, "rain" bonus drops, tipping between players.
- Live wins feed (Recent Winners), favourites, recently played.
- Single-tier referral links and commissions: a percentage of the house
  profit generated by an invited user (default 10%, adjustable in the panel)
  is paid directly to the user who invited them.
- Configurable "players online" social proof layer.
- **Tournaments**: casino and sports leaderboards with free or paid entry and
  a growing prize pool; players join at `/tournaments`, follow their position
  live, and see running tournaments on the landing page. Joins respect
  responsible-gaming limits; every money move (entry, prize, refund) is one
  ledger transaction.

### 🎨 Brand and visual identity

- Theme editor with live preview and 3 ready-made themes, logo/favicon/font
  upload (**Personalization**).
- Form-based static page and homepage slider editors (About, Careers, Press,
  Contact, etc.); there is no drag-and-drop page builder.

### 🛠️ Admin panel

Menu groups: **Overview** (Dashboard, Analytics) · **Customers** (Users,
Agents, Segments, Tickets) · **Wallet** · **Compliance** (KYC, Risk,
Reconciliation, Responsible Gaming; Audit Log) · **Products** (Casino
Provider, In-house Games, Sportsbook) · **Engagement** (Promotions, VIP,
Tournaments, Communication, Chat) · **Platform** (Settings: General · Modules ·
Currencies · Jurisdictions · Brands · SEO; Personalization; Roles; System
Health & Logs) · **Demo & Simulation** (Demo Data, Bots).

## Try it

| | |
|---|---|
| **Live demo** | [app.VIP90.bet](https://app.VIP90.bet?utm_source=github&utm_medium=referral&utm_content=readme_hero&utm_campaign=vip90b2b_p1) — free signup demo: play-money balance, no real money; registration required. |
| **Self-host** | `git clone` → `docker compose up -d` → open `/install` (EN/TR wizard). |
| **Product & sales** | [vip90.bet](https://vip90.bet) — modules, integration and support talks. |

## Module System

VIP90.bet's core (user management, wallet, bonus/wagering engine, referral
commissions, KYC, risk, admin panel, i18n) is **always on**: it is not a
module and works fully without any add-on.

Seven modules are switched on and off in the admin panel (**Settings →
Modules**); when a license server is configured, the license state is
checked as well (`server/src/modules/registry.js`). The **Email Gateway** card
at the end of the same screen is not a module: it belongs to the core, is
always on, and is where the email provider (Mailtrap Email API or SMTP) is configured.

| Module | Provides | How it ships | Dependency |
|---|---|---|---|
| **Betting** (`betting`) | Odds feed, bet slip, automatic settlement | **Paid add-on** (`server/src/premium/betting`) | Contract with a sports data provider |
| **Casino Content** (`casino-content`) | Aggregator connector for slots/table games | **Paid add-on** (`server/src/premium/igames`) | Aggregator contract |
| **In-house Games** (`inhouse-games`) | 15 provably fair games served from a separate game server (JWT + origin protected) | **Paid add-on** (`server/src/premium/inhouse-provider`) | None, no third-party contract |
| **Crypto Payment Gateway** (`crypto-payment`) | USDT-TRC20 deposits/withdrawals | Included with the core | None |
| **Slikair Payment Gateway** (`slikair-payment`) | Card and alternative-method deposits | Included with the core; exempt from the license check | Slikair merchant account |
| **KYC Identity Verification** (`kyc-verification`) | Local document review or Sumsub | Included with the core | Third-party contract if Sumsub is chosen |
| **SMS Gateway** (`sms-gateway`) | System and campaign SMS | Included with the core | Twilio account |

The three paid add-ons live under `server/src/premium/` as **private git
submodules**; the core starts without them (optional dynamic import; their
endpoints answer `503 MODULE_NOT_INSTALLED`). While a module is switched off
its API endpoints answer `MODULE_DISABLED` and the rest of the platform keeps
working. To install the add-ons, see
[Installation § Add-on modules](docs/product/01-kurulum.md#add-on-modules-in-house-games-sports-betting-casino-content).
**Live Casino is a planned future update** and does not exist as a module
yet. Data/content provider contracts are separate from the platform: **bring
your own provider**, or ask us for an introduction to get started.

## Architecture and Tech Stack

```
client/    React 19 + Vite + Tailwind + Zustand — SPA, PWA, Capacitor (iOS)
server/    Node.js + Express + MongoDB (Mongoose) + Socket.IO
           JWT auth · Zod validation · Helmet · rate limiting
installer/ Browser-based setup wizard (/install)
deploy/    Caddy reverse proxy configuration (Docker)
server/src/premium/   Paid add-ons (private git submodules)
  inhouse-provider/   game engine + game-host/ (separate React/Vite app)
  betting/            settlement + odds feed client + sync jobs
  igames/             casino aggregator integration
console/   Platform Owner console SPA for multi-operator installations
```

`docker compose` runs only the `mongo`, `app` and `caddy` services;
`game-host` is **not** in Docker and is installed
separately ([Installation](docs/product/01-kurulum.md)). MongoDB must run as a
single-node replica set (multi-document transactions are used).

**Notable technical decisions:**

- **Real-time layer** over Socket.IO: odds, the online player counter, live
  chat and the wins feed are all push-based (no polling).
- **Module gate** (`moduleGate` middleware) checks the license and panel
  switch on every request and returns a consistent error contract (except
  `/api/igames`, which only checks the provider token).
- **Shared UI building blocks**: page templates (`PageWithRail`,
  `HomeSidebar`) are managed in one place, so copies cannot drift apart.
- Automated test suite covering auth, betting, wagering, the module gate and
  i18n (`npm test`).
- **Tenancy layer:** verified host-to-tenant resolution, tenant-scoped data access, per-tenant callback attribution, separate platform/partner APIs, and staff/platform scope checks.
- **Capacity sampler:** every 10 seconds it samples connected sockets and process CPU; every 15 minutes it persists socket p95, event-loop p99 and CPU average for threshold evaluation.

## Quick Start

For a single-operator installation, use the setup wizard below. For a new central multi-operator installation, do not use that wizard: set the multi-mode environment values, run migrations, bootstrap the first Platform Owner, then provision operators from `/console`. The exact [single-versus-multi checklist](docs/product/12-cok-operator.md#new-central-installation-from-an-empty-database) includes the bootstrap command.

### With Docker (recommended)

```bash
cp .env.docker.example .env     # DOMAIN, JWT_SECRET, JWT_REFRESH_SECRET, CLIENT_URL, SMTP...
docker compose up -d            # mongo + app + caddy
```

Then open **`https://DOMAIN/install`** in the browser: a one-page wizard
creates the first admin account and sets the site name and currency. The
`.env` file must be filled in beforehand (sessions cannot be issued without
the JWT keys); the wizard writes the admin account, the site name/currency
and which of the Crypto/KYC modules start enabled (KYC on by default, Crypto off).

### Manual installation

```bash
npm i && npm i --prefix server && npm i --prefix client   # core dependencies
cp server/.env.example server/.env                        # fill in MONGODB_URI, JWT_*, CLIENT_URL
npm start                                                 # client build + server
```

`npm run install:all` also installs the add-on directory (`game-host`) and
skips it with a warning when the add-on is not present. MongoDB must be a replica set. Open **`/install`** while the server
is running.

To install the add-ons (In-house Games, Sports Betting, Casino Content):
[docs/product/01-kurulum.md § Add-on modules](docs/product/01-kurulum.md#add-on-modules-in-house-games-sports-betting-casino-content).

### Development

```bash
npm run dev   # client + server
```

### Tests

```bash
npm test               # unit/integration tests (server + client i18n/admin/utils); needs a local MongoDB
npm run test:network   # tests that call real external services (Slikair sandbox)
npm run test:e2e       # Playwright end-to-end tests
```

### Local demo / homologation (redesigned player UI)

The redesigned player UI is opt-in: build or serve the client with
`VITE_PLAYER_UI=redesign`; without it the classic interface is used.

A local-only demo of the redesigned player interface, with fictitious data and
**no real money**: with `HOMOLOGATION_MODE=true` the server refuses every
payment route (403 `PAYMENTS_LOCKED_HOMOLOGATION`). Step by step, including the
MongoDB replica set and `server/.env`: [docs/DEMO.md](docs/DEMO.md).

```bash
(cd server && node src/server.js)                     # API on :3001, HOMOLOGATION_MODE=true in server/.env
(cd client && VITE_PLAYER_UI=redesign npx vite --host 127.0.0.1)   # UI on http://localhost:5173
(cd server && DEMO_PLAYER_PASSWORD='…' node scripts/demo-homologation-seed.mjs)   # fictitious player + demo balance
npm run test:e2e:redesign                             # Playwright against the running demo stack
```

Docs: [baseline](docs/BASELINE.md) · [audit](docs/AUDIT.md) ·
[API map](docs/API-MAP.md) · [design system](docs/DESIGN-SYSTEM.md) ·
[QA](docs/QA.md) · [release gates](docs/RELEASE-GATES.md).

## Security

- HMAC-SHA256 **provably fair** round generation, verifiable by the player.
- JWT-based sessions, scoped tokens for embedded/casino views.
- `helmet`, `express-mongo-sanitize`, layered `express-rate-limit` (limits
  are constants in `server/src/middleware/rateLimit.js`, not env settings).
- TOTP 2FA for admins; optional IP/CIDR restriction for `/api/admin/*` with
  `ADMIN_ALLOWED_IPS`, and Cloudflare Turnstile (both off until configured).
- In multi mode, staff 2FA is mandatory, tenant-owned collections are enforced
  by the tenancy layer, and platform staff are read-only on tenant routes unless
  a Platform Owner grants a time-limited, audited write exception.
- With the `kyc-verification` module on, player withdrawals require an
  approved KYC (`KYC_REQUIRED`).
- License and permission boundaries enforced at the API level by the module
  gate.
- Role-based access control (RBAC): every admin endpoint checks a permission.
- Audit trail for all critical admin actions (player interventions, financial
  operations, KYC decisions, module changes).
- Billing records and NGR definitions retain their legal retention metadata;
  multi-mode audit retention is configured with a minimum of five years.
- Responsible gaming controls: deposit/withdrawal/loss/wager limits, cool-off
  periods, self-exclusion, account restrictions.
- Live chat moderation: bans, mutes and message deletions are logged with
  permission checks.
- Financial ledger: every wallet operation is atomic, idempotent and
  auditable.
- The source and license status of visual assets is recorded; provider logos
  are used under the casino content aggregator's guarantee.

## Documentation

Operator documentation lives in [`docs/product/`](docs/product/README.md):

- [Installation](docs/product/01-kurulum.md) · [Configuration](docs/product/02-yapilandirma.md)
- [Module System](docs/product/03-modul-sistemi.md) · [API Reference](docs/product/05-api-referansi.md)
- [FAQ](docs/product/06-sss.md) · [Video Storyboards](docs/product/07-video-storyboardlari.md)
- [Known Limitations](docs/product/09-bilinen-kisitlar.md) · [Bonus and Wagering](docs/product/10-bonus-ve-cevrim.md)
- [Admin Tools — Activity Feed, Demo Data, Casino Rewards](docs/product/11-admin-araclari.md)
- [Multi-operator Installation](docs/product/12-cok-operator.md)
- [Adding a New Provider](docs/providers/adding-a-provider.md)

Payment and KYC integrations included with the core:
[Crypto Payments — TRC20 USDT](docs/providers/crypto-trc20.md) ·
[Local (Manual) KYC](docs/providers/local-kyc.md) ·
[Sumsub KYC](docs/providers/sumsub-kyc.md) ·
[Slikair Payments](docs/providers/slikair.md).

The technical documentation and game maths of the paid add-ons (In-house
Games, Sports Betting, Casino Content) ship with the add-ons. Release
history: [`CHANGELOG.md`](CHANGELOG.md) (in Turkish).

## Roadmap

The platform is under active development. The items below are features that
are **missing, planned, or present only as a schema/partial implementation
that does not work end to end**; they were confirmed by a code audit and are
not hidden. Full details and code references:
[Known Limitations](docs/product/09-bilinen-kisitlar.md).

- **Live Casino**: live dealer table/video games are a planned future update;
  there is no `live-casino` module, connector or gate in the code.
- **Multi-tier affiliate**: today there is a single tier only. A percentage of
  the house profit an invited user generates goes directly to the person who
  invited them; sub-referrals (tier 2 and beyond) earn nothing yet.
- **Brand data isolation inside an operator**: operators (tenants) are isolated
  from each other since 1.1.0, but brands within one operator share its data;
  the core models carry no `brandId`.
- **Horizontal scaling beyond measurement (İP-10):** 1.2.0 measures capacity
  and alerts by threshold; it does not add a distributed scaling controller.
- **Provider fees outside casino rounds:** provider fee schedules currently
  aggregate casino-provider GGR only.
- **A chargeback source other than Slikair:** verified chargeback ingestion is
  currently implemented for Slikair.

## Licensing

The core platform is licensed under the
[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`) and
published in the public
[`vip90-bet-core`](https://github.com/AfiliKod/vip90-bet-core) repository.
Under the AGPL, an operator who modifies the core and offers it to users over
a network must make the modified source code available to those users.

VIP90's own product modules run inside the core under an additional permission
(AGPL section 7) in [`LICENSE-EXCEPTION.md`](LICENSE-EXCEPTION.md); the core
itself and every modification of it stay AGPL.

The In-house Games, Sports Betting and Casino Content add-ons are separate,
closed-source commercial products; they are kept in their own private
repositories and licensed independently of the core license.

### Third-party data

The geo-block's optional GeoIP fallback can use DB-IP's IP to Country Lite
database, which each install downloads itself (`scripts/geoip-update.mjs`); no
database is in this repository. It is licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): **[IP geolocation by
DB-IP](https://db-ip.com)**. When a DB-IP country database is loaded, CORE's
client renders that attribution automatically in the site footer and legal
pages; custom front ends must display it themselves.

For pricing, support terms and supply details, contact the sales team via
[vip90.bet](https://vip90.bet).

## Legal notice

**This software is a toolkit, not a licence to operate.** Offering real-money
betting or games of chance is regulated in most countries and usually requires
a prior operator licence from the competent authority. Running this code for
real-money play without that licence — or making it reachable from a
jurisdiction where it is prohibited — is illegal in those places and is your
responsibility alone, not the responsibility of this repository's authors.

- Nothing in this repository is legal advice. Before deploying anything that
  touches real money, get advice on your target jurisdictions and check the
  payment providers' own terms.
- The built-in responsible-gaming controls (deposit/loss/wager limits, cool-off,
  self-exclusion), KYC hooks and audit logging are **implementation tools**.
  They do not by themselves satisfy any regulator's requirements, and no
  compliance claim is made or implied.
- Age restriction: the player UI is intended for adults (18+, or the higher
  legal age where you operate).
- The provably-fair implementation is a cryptographic commitment scheme for
  round transparency. It is not a certification — game fairness and RNG
  certification requires an accredited testing lab.
- The demo screenshots show a local instance with generated data; no real
  player, operator or payment-provider data is present.
- This software may be deployed worldwide; the legal basis for operating a
  betting service is the operator's responsibility in their own jurisdiction.
  No gambling licence is claimed or implied here, and no earnings, winnings or
  revenue claims are made anywhere in this project.
- It is not marketed, sold, or supported for operation in Türkiye, where
  offering betting services is illegal. The Turkish-language interface and
  `README.tr.md` exist for developers auditing the code — not as an offer to
  the Turkish market.

Use it to build and test your own product, or to run a licensed operation with
the right paperwork in place.

---

<sub>Built with Node.js · Express · React · MongoDB · Socket.IO.</sub>
