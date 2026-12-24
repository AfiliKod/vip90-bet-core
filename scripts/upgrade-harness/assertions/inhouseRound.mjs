/**
 * Row U2: an in-house round (provider wallet callback: debit, then settle) succeeds for a legacy
 * account after the upgrade, including an account that carried no `tenantId` (an account the
 * tenancy backfill has not stamped, regression of 2026-11). Such an account is a data defect:
 * the check runs the documented repair (`restampTenantId()`, the function behind
 * `server/scripts/tenancy-restamp.mjs`), expects it to stamp the default tenant on that account
 * and to be idempotent, and then expects the round to pass.
 *
 * Runs the real provider callback router (HMAC verification, idempotent receipts, ledger, round)
 * over HTTP on an ephemeral loopback port (see `startApp`). The provider's operator record is given a throwaway wallet-callback secret in
 * the disposable test database (sanitised snapshots carry none). When the in-house provider is
 * not installed in this checkout, the check is reported as skipped, never as passed.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROXY = fileURLToPath(new URL('../../../server/src/premium/inhouse-provider/inhouseProviderProxy.js', import.meta.url));

const check = (name, ok, detail, extra = {}) => ({ name, ok: Boolean(ok), detail, ...extra });

export function inhouseProviderInstalled() {
  return existsSync(PROXY);
}

/**
 * The provider callback router behind the same tenant resolution and raw-body JSON parser as
 * `createApp()`. The app's
 * module gate in front of it needs the install's licence and module switch, which a sanitised
 * snapshot does not carry (licence keys are stripped), so the router is mounted directly: the
 * callback handler, its HMAC check and its player tenant scope (where the 2026-11 regression was)
 * are the code under test.
 */
async function startApp() {
  const { default: express } = await import('../../../server/node_modules/express/index.js');
  const { default: router } = await import(pathToFileURL(PROXY).href);
  const { resolveTenantHost } = await import('../../../server/src/middleware/tenantHost.js');
  const app = express();
  // The app's tenant resolution (single mode: the default tenant), as in `createApp()`.
  app.use(resolveTenantHost());
  app.use('/api/inhouse-provider/callback', express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use('/api/inhouse-provider', router);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function callback(base, operatorKey, secret, body) {
  const raw = JSON.stringify(body);
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
  const res = await fetch(`${base}/api/inhouse-provider/callback/${operatorKey}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature, 'x-timestamp': timestamp },
    body: raw,
  });
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json };
}

/**
 * Plays one debit + settle round for `userId` and verifies balance, ledger rows and the round.
 * @param {import('mongodb').Db} db
 */
async function playRound(db, base, { operatorKey, secret, userId, label, tenantId }) {
  const users = db.collection('users');
  const before = await users.findOne({ _id: userId });
  const bet = 1;
  const payout = 2;
  const roundId = `upgrade-u2-${randomBytes(6).toString('hex')}`;
  const common = { roundId, externalPlayerId: String(userId), gameId: 'dice' };
  const debit = await callback(base, operatorKey, secret, { ...common, type: 'debit', txnId: `${roundId}-d`, amount: bet, bet });
  const settle = await callback(base, operatorKey, secret, {
    ...common, type: 'settle', txnId: `${roundId}-s`, bet, payout, net: payout - bet,
  });
  const after = await users.findOne({ _id: userId });
  const round = await db.collection('casinorounds').findOne({ userId, gameId: 'inhouse-dice' }, { sort: { _id: -1 } });
  const ledger = await db.collection('transactions').countDocuments({ userId, note: `inhouse:dice:${roundId}` });
  const expected = Number((before.balance - bet + payout).toFixed(2));
  const ok = debit.json?.approved === true && settle.json?.approved === true
    && Number(after.balance.toFixed(2)) === expected && ledger === 2 && round
    && String(round.tenantId) === String(tenantId);
  return check(`inhouse-round:${label}`, ok,
    `debit ${debit.status} ${JSON.stringify(debit.json)}, settle ${settle.status} ${JSON.stringify(settle.json)}, `
    + `balance ${before.balance} -> ${after.balance} (expected ${expected}), ledger rows ${ledger}, `
    + `round ${round ? `tenant ${round.tenantId}` : 'missing'}`);
}

/**
 * Runs the tenancy repair (single mode) and checks it stamped the unstamped account, and that a
 * second run finds nothing.
 * @param {import('mongodb').Db} db
 */
async function restampUnstamped(db, userId, tenantId) {
  const { restampTenantId } = await import('../../../server/src/tenancy/restamp.js');
  const first = await restampTenantId();
  const account = await db.collection('users').findOne({ _id: userId }, { projection: { tenantId: 1 } });
  const second = await restampTenantId();
  return [
    check('tenancy-restamp:stamps-unstamped-account',
      first.collections.users?.stamped >= 1 && String(account?.tenantId) === String(tenantId),
      `users stamped ${first.collections.users?.stamped ?? 0} (total ${first.totalStamped}); account tenant ${account?.tenantId ?? 'missing'}`),
    check('tenancy-restamp:idempotent', second.totalUnstamped === 0 && second.totalStamped === 0,
      `second run: ${second.totalUnstamped} unstamped, ${second.totalStamped} stamped`),
  ];
}

/**
 * @param {{ db: import('mongodb').Db }} ctx
 * @returns {Promise<Array<{ name: string, ok: boolean, detail: string, skipped?: boolean }>>}
 */
export async function checkInhouseRounds({ db }) {
  if (!inhouseProviderInstalled()) {
    return [check('inhouse-round', true, 'skipped: the in-house provider is not installed in this checkout', { skipped: true })];
  }
  const tenant = await db.collection('tenants').findOne({ isDefault: true });
  if (!tenant) return [check('inhouse-round:default-tenant', false, 'no default tenant')];
  let operator = tenant.providerOperatorId
    ? await db.collection('operators').findOne({ _id: tenant.providerOperatorId })
    : await db.collection('operators').findOne({ operatorKey: 'vip90' });
  if (!operator) return [check('inhouse-round', true, 'skipped: the snapshot has no in-house provider operator', { skipped: true })];
  const secret = randomBytes(24).toString('hex');
  await db.collection('operators').updateOne({ _id: operator._id }, { $set: { walletCallbackSecret: secret } });
  operator = await db.collection('operators').findOne({ _id: operator._id });

  const players = await db.collection('users').find({
    role: 'user', isActive: { $ne: false }, isSeed: { $ne: true }, isBot: { $ne: true }, balance: { $gte: 1 },
  }).sort({ _id: 1 }).limit(2).toArray();
  if (players.length < 2) return [check('inhouse-round:players', false, `${players.length} legacy player(s) with a balance`)];
  // The second account loses its tenantId: the shape of an account the backfill never stamped.
  await db.collection('users').updateOne({ _id: players[1]._id }, { $unset: { tenantId: '' } });
  const repair = await restampUnstamped(db, players[1]._id, tenant._id);

  const app = await startApp();
  try {
    return [
      ...repair,
      await playRound(db, app.base, { operatorKey: operator.operatorKey, secret, userId: players[0]._id, label: 'legacy-account', tenantId: tenant._id }),
      await playRound(db, app.base, { operatorKey: operator.operatorKey, secret, userId: players[1]._id, label: 'legacy-account-without-tenantId-after-restamp', tenantId: tenant._id }),
    ];
  } finally {
    await app.close();
  }
}

export default checkInhouseRounds;
