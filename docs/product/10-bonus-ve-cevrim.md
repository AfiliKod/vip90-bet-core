# Bonus and Wagering — Locked Balance Model

_Last verified: 2026-12-03 against `server/src/services/wagering.js`, `server/src/services/promotionBonus.js`, `server/src/controllers/promotions.js`, `server/src/controllers/admin.js` (`updateBalance`, `listUserBonuses`, `forfeitUserBonus`), `server/src/controllers/transactions.js` and `server/src/controllers/bank.js`._

This document explains how a bonus behaves once it is granted: where the money goes, when it can be withdrawn, how wagering progresses and what happens when a player withdraws before finishing. The model was introduced on 2026-07-09 (internal plan `docs/superpowers/plans/2026-07-08-bonus-playable-lockbalance.md` and design `docs/superpowers/specs/2026-07-08-bonus-playable-lockbalance-design.md` — internal planning files are not published here).

## The model in one paragraph

A granted bonus is added **directly to the player's real `balance`** and can be played immediately — on sports bets, in-house games and the Igames casino (which takes the whole `balance` at launch). The bonus amount is **locked**: it cannot be withdrawn until the bonus's wagering requirement is complete. Nothing in the betting or casino code paths knows about bonuses; the lock is enforced only at withdrawal.

Before 2026-07-09 the bonus sat in a separate `bonusBalance` pool that could not be spent at all, so a player whose only money was a bonus could never play, and wagering never progressed.

## Terms

| Term | Meaning | Source |
|---|---|---|
| `balance` | Real money **plus** every granted bonus. This is what games and bets spend. | `User.balance` |
| `locked` | Sum of `bonusAmount` over the player's `BonusWagering` records with `status: 'active'`. Computed on every read; there is no stored field. | `getLockedAmount(userId)` |
| `withdrawable` | `max(0, balance − locked)` | `getSpendableBreakdown(userId)` |
| `bonusBalance` | Kept only as a display mirror of `locked`. It is no longer a spendable pool. | `User.bonusBalance` |

The `POST /api/auth/login` and `POST /api/auth/refresh` responses carry `locked` and `withdrawable` next to `balance` (`enrichWithLockedBalance` in `server/src/controllers/auth.js`). The header balance shows a "locked" badge when `locked > 0`.

## How a bonus is granted

| Path | Wagering requirement | Deadline | Ledger entry |
|---|---|---|---|
| Player claims a promotion — `POST /api/promotions/:id/claim` | `bonus × promo.wageringMultiplier` (default ×35), where `bonus` is `promo.amount`, or for a welcome promotion `min(first deposit × matchPercent / 100, promo.amount)` (see below) | `promo.deadlineDays` (default 30) | `type: 'bonus'`, idempotency key `promo_claim_<promoId>_<userId>`; credit, ledger row, wagering record and `claimedBy` are written in one transaction (a second claim returns `409 ALREADY_CLAIMED`) |
| Admin sends a bonus — `PATCH /api/admin/users/:id/balance` with `type: 'bonus'` | `amount × 35` (fixed) | 30 days (fixed) | `type: 'bonus'`, key `admin_balance_<userId>_<uuid>` |

Both paths `$inc` the real `balance` and create one `BonusWagering` record (`status: 'active'`). Admin bonuses are recorded with `source: 'admin_adjustment'`.

## How wagering progresses

Every settled stake calls `recordWagering(userId, gameType, amount)`:

- sports bets — `server/src/controllers/bets.js` (`gameType: 'sports'`)
- Igames and in-house rounds — the `CasinoRound` post-save hook (`casino_slot` / `inhouse`)

Each active wagering record gets `amount × weight` added to `wageringProgress`, capped at `wageringRequired`. Default weights (`DEFAULT_WEIGHTS` in `wagering.js`); a promotion can override them with `gameWeights`:

| `gameType` | Weight |
|---|---|
| `sports` | 1.0 |
| `casino_live` | 0.7 (defined, but no code path records this type today) |
| `casino_slot` | 0.5 |
| `inhouse` | 0.5 |

When progress reaches the requirement the record becomes `completed`, drops out of `locked`, and the bonus money is withdrawable. Nothing is added to `balance` at that moment because it is already there. `POST /api/promotions/:id/wagerings/:wid/convert` and `convertBonus()` remain for backward compatibility; on a completed record they only refresh the mirror and never credit twice.

## Withdrawing while a bonus is active

`POST /api/transactions/withdraw` and the bank withdrawal request (`createWithdraw` in `bank.js`) both run the same gate:

1. If `amount ≤ withdrawable`, the request proceeds normally and the bonus is untouched.
2. If `amount > withdrawable` and there is no active bonus, the response is `400 INSUFFICIENT_BALANCE`.
3. If `amount > withdrawable` and a bonus is active, the response is **`409 ACTIVE_BONUS_LOCK`** with a message naming the locked amount. The client shows a confirmation dialog and, if the player agrees, repeats the request with `confirmForfeit: true`.
4. With `confirmForfeit: true` the server first calls `previewForfeitAmount()`, which changes nothing. If even after forfeiting the requested amount would not be withdrawable, it rejects with `400 INSUFFICIENT_BALANCE` and the bonus is kept. A forfeit cannot be undone, so it is never triggered when it would not help.
5. Otherwise `forfeitActiveWagerings()` marks every active record `forfeited` and removes the **unwagered share** of each bonus from `balance`, writing one `type: 'bonus_forfeit'` ledger entry **per wagering record** (key `forfeit_<wageringId>`, metadata `{ reason, wageringId, forfeitAmount, deducted }`). Status change, balance debit and ledger row of each record commit in one transaction. The balance never goes below 0: if the player has less than the forfeit amount, only what is left is deducted (`amount = -deducted`), and no row is written when nothing is deducted:

```
forfeitAmount = bonusAmount × (wageringRequired − wageringProgress) / wageringRequired
```

The share already wagered stays with the player.

## Welcome bonus (deposit match)

A `welcome` promotion is a deposit match (`server/src/services/promotionBonus.js`). It can be claimed only after the player's first completed deposit (`Transaction` `type: 'deposit'`, `status: 'completed'`, any path: bank approval, PSP, demo). The credit is `first deposit × matchPercent / 100` (`matchPercent` empty means 100), capped at `promo.amount`, rounded to cents; the bonus ledger row stores the deposit in `metadata.depositTransactionId`. A claim without a deposit returns `400 DEPOSIT_REQUIRED` and changes nothing. The other types (`trial`, `freeBet`, `reload`) credit their fixed `amount`.

Promotion descriptions take the placeholders `{amount}` (the promotion amount in the active currency) and `{percent}` (the match share); do not type an amount or currency symbol into the text.

## Deneme Bonusu (trial promotion)

`server/scripts/add-deneme-bonusu-promotion.mjs` creates a ready-made trial promotion. It is idempotent: if a promotion titled "Deneme Bonusu" exists, the script skips it.

| Field | Value |
|---|---|
| `type` | `trial` |
| `amount` | 100 |
| `minOdds` | 1.8 |
| `wageringMultiplier` | 35 |
| `deadlineDays` | 30 |

```bash
node server/scripts/add-deneme-bonusu-promotion.mjs
```

After it is created, the promotion is edited like any other from **Admin → Promotions** (`GET/POST/DELETE /api/admin/promotions`).

## One-off operational scripts (already run on the reference deployment)

Both scripts default to `--dry-run` and write only with `--commit`.

- `server/scripts/migrate-bonus-to-balance.mjs`: moves bonuses granted under the old model (`bonusBalance > 0`, never added to `balance`) into `balance`. Each migrated user is stamped with `User.bonusModelBMigratedAt`, so running the script again can never credit twice. Run it once, right after deploying the locked-balance model and before any new bonus is granted.
- `server/scripts/reset-to-clean-slate.mjs`: a destructive "clean slate" for a test deployment going live. It withdraws every non-admin Igames wallet to the house, zeroes local `balance`/`bonusBalance` and deletes `CasinoRound`/`CasinoSession`, keeping `Transaction` and `BonusWagering` as the audit trail. It never runs automatically.

## Cancelling one bonus from the admin panel

An admin with `admin:users:balance` can cancel a single bonus: **Users → player → Balance → Bonuses** lists the active bonuses and the 20 most recent finished ones, and every active bonus has a **Cancel bonus** button. The confirmation shows the exact amount that will be debited and takes an optional reason. Demo admins are refused.

`POST /api/admin/users/:id/bonuses/:wageringId/forfeit` (`forfeitUserBonus`) applies the forfeit rule above to that one record only, in one transaction:

- the record is claimed `active → forfeited` with a conditional update and stamped `forfeitedAt`, `forfeitedBy`, `forfeitNote`, `forfeitRequestId` and `forfeitedAmount`;
- the **unwagered share** is debited, never more than the balance (the balance never goes below 0);
- one `bonus_forfeit` ledger row (`source: 'admin'`, `idempotencyKey: admin_bonus_forfeit_<wageringId>`, `referenceId` = the wagering, `metadata.reason: 'admin_forfeit'`) is written when something is debited;
- `bonusBalance` is set to the sum of the bonuses that stay active, so other bonuses keep their lock.

Example: balance 1,500 with an active 1,000 bonus and an active 500 bonus; cancelling the 1,000 one leaves balance 500, locked 500. A repeat with the same `requestId` returns the first result (`duplicate: true`); a record that is no longer active answers `409 BONUS_NOT_ACTIVE`, one that belongs to another player `404`. Every successful cancel writes a `BONUS_FORFEIT` admin audit row with the record id, the debited amount and the reason.

## When a bonus expires

_Since 2026-10-03 (before that an expired bonus was simply unlocked — see [09](09-bilinen-kisitlar.md#bonus-expiry--resolved-2026-10-03))._

When a wagering record passes its `deadline` while still `active`, `expireWagering()` (`server/src/services/wagering.js`) applies the forfeit rule above: the **unwagered share** (`bonusAmount × remaining / required`) is taken back from `balance`, the wagered share stays with the player, and the balance never goes below zero (if the bonus was already lost in play, only what is left is taken). Status change, balance update and the `bonus_forfeit` ledger row (`idempotencyKey: bonus_expire_<wageringId>`, `metadata.reason: 'expired'`) happen in one DB transaction; a conditional claim makes concurrent processing deduct once.

Expiry is processed:

- before `recordWagering` credits a stake,
- before every lock / withdrawable calculation (`getLockedAmount`, `getSpendableBreakdown` — so the withdrawal gate never works from a stale balance),
- hourly for everyone by `server/src/jobs/bonusExpiry.js` (players who never bet again).

## Noncustodial operators

For a tenant whose product mode is `noncustodial` the player has no platform balance, so a promotion claim does not credit one and writes no `BonusWagering`: the bonus and its terms (`wagering: { multiplier, required, deadline, gameWeights }`) are handed to the product module's `rewardPayout` hook ([Reward payouts](13-product-module-api.md#reward-payouts)), which holds the bonus until the player's own settled play covers `required` and then pays it. The claim answers `payout: { id, status }` instead of `balance`. Deposit-match promotions (`welcome`) are refused there (`409 DEPOSIT_MATCH_UNAVAILABLE`): their amount comes from the first deposit in the platform ledger, and such an operator's deposit bonuses come from the product module's own programme instead (NC: the first five wallet deposits). The admin promotion editor hides the deposit-match type for that tenant and lists existing deposit-match promotions with a warning (they are not changed). The module applies the promotion's `gameWeights` with CORE's `getWeight(gameType, gameWeights)` to its own play (NC: chain rounds are game type `inhouse`, so a promotion with `gameWeights.inhouse: 1` counts the full stake). A bonus the module drops unwagered is reported back to CORE (`recordRewardPayoutForfeit`) and subtracted from the tenant's `bonusCost`. The admin forfeit and convert actions above apply to custodial bonuses only; the admin balance change (`credit`, `debit`, `bonus`) and the bonus forfeit answer `410 CUSTODIAL_DISABLED` there. The player's claim message says the reward is queued to the on-chain rewards pool, not that it was added to the balance.

## Known gaps

- The admin bonus path uses a fixed ×35 / 30-day rule that cannot be configured from the panel.
