# VIP90.bet Product Documentation

This directory is written for operators who have purchased the product — not for developers who already know the codebase (that documentation lives in our internal planning directory `docs/superpowers/`, which is not published to this repository, and in code comments).

For version 1.2.0, this directory contains current operating information for provider-fee schedules/NGR, capacity thresholds, operator-specific PWA manifests, partner grants, and Slikair reversals.

- [01 — Installation](01-kurulum.md) — from scratch to a working core setup (Docker or manual), plus how to install the paid add-ons (In-house Games, Sports Betting, Casino Content).
- [02 — Configuration](02-yapilandirma.md) — `.env` variables (including which listed ones the code does not read) and panel-managed settings with their menu locations.
- [03 — Module System](03-modul-sistemi.md) — the difference between the core platform, the three paid add-ons and the built-in modules; the seven modules and their gates.
- [05 — API Reference](05-api-referansi.md) — endpoint summary (core, add-on and admin routes).
- [06 — Frequently Asked Questions](06-sss.md)
- [07 — Video Library Storyboards](07-video-storyboardlari.md) — the foundation for actual video recording, no videos have been produced yet.
- [09 — Known Limitations](09-bilinen-kisitlar.md) — remaining gaps (Live Casino, multi-tier affiliate, provider-side bonus/freeround constraints, Slikair webhook signature, partly English admin panel in six languages, multi-brand isolation, reconciliation stubs); items fixed on 2026-10-03 (KYC withdrawal gate, Turnstile/admin IP allowlist, ledger double writes, deploy gaps, Slikair deposit risk check) are kept there as RESOLVED notes. Also covers the in-house games compliance audit (2026-10-08): the age gate, per-round responsible-gaming limits, the session cap and the standalone audit report are RESOLVED there; KYC for casino launch, jurisdiction/geo blocking, RNG modulo bias, the in-engine session limit and the missing RTP simulators are listed as still open.
- [10 — Bonus and Wagering](10-bonus-ve-cevrim.md) — locked-balance bonus model, wagering weights, withdrawal/forfeit flow, trial bonus script.
- [11 — Admin Tools](11-admin-araclari.md) — live activity feed, demo data generator, casino rewards (bonus call + freeround), tournaments (growing prize pools, scoring, prize payout, demo mode).
- [12 — Multi-Operator Installation](12-cok-operator.md) — operator provisioning, the platform console, partners, NGR, and statements in a new central installation.
- [13 — Product Module Extension API](13-product-module-api.md) — optional product manifests, tenant entitlements, HTTP/socket custodial gates, client hooks and lifecycle contracts.
- [14 — Compliance Policy](14-compliance-policy.md) — platform, jurisdiction and operator compliance rules (strictest wins), policy versions, the decision log and its API.
- [Adding a New Provider](../providers/adding-a-provider.md) — documented implementation patterns for payment, KYC, SMS, email, and casino-content providers.

Related documents outside this directory: [`docs/seo-settings.md`](../seo-settings.md) (SEO settings), [`docs/mail-templates.md`](../mail-templates.md) and [`docs/sms-gateway/README.md`](../sms-gateway/README.md) (email and SMS), [`docs/social-login.md`](../social-login.md) (Google / Telegram / MetaMask sign-in, panel + `.env` setup), and the core payment/KYC integrations in `docs/providers/` ([crypto](../providers/crypto-trc20.md), [local KYC](../providers/local-kyc.md), [Slikair](../providers/slikair.md), [Sumsub](../providers/sumsub-kyc.md)). Game mathematics and the technical documentation of the paid add-ons ship with the add-ons.

## Status note (honesty)

This documentation reflects the **actual** code in the repository — it does not present unfinished work (e.g., Live Casino, one-click module purchase) as if it exists. Last full audit against the code: 2026-10-03; updated the same day after the internal PR #132 code fixes, and on 2026-10-08 for the email/SMS gateways, the Communication page, the seventh module and i18n coverage. Premium add-on behavior was read from the add-on source in the main checkout; if a statement here and the running system disagree, the code wins and the document should be corrected.
