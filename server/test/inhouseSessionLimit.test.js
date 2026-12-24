import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { enforceInhouseSessionLimit } from '../src/middleware/inhouseSessionLimit.js';
import { verifyInhouseCallback } from '../src/middleware/inhouseCallbackSignature.js';

/** Run the CORE signature layer over `req` with a verifier answering `valid`. */
async function throughSignatureLayer(req, valid = true) {
  await verifyInhouseCallback({ verify: async () => valid })(req, {}, () => {});
  return req;
}

function fakeRes() {
  const res = { statusCode: null, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

const run = async (mw, reqOrPromise) => {
  const req = await reqOrPromise;
  const res = fakeRes();
  let nextArg; let called = false;
  await mw(req, res, (e) => { called = true; nextArg = e; });
  return { called, nextArg, res, req };
};

/** Oturum servisinin gözlemlenebilir taklitçisi. */
function fakeSessionService({ active = null, expired = false } = {}) {
  const calls = { begin: [], touch: [], close: [], limit: [] };
  return {
    calls,
    getActiveInhouseSession: async () => active,
    closeInhouseSession: async (a) => { calls.close.push(a); },
    touchInhouseSession: async (a) => { calls.touch.push(a); },
    beginInhouseSession: async (a) => { calls.begin.push(a); return { session: {}, restarted: a.restart ?? false } },
    resolveSessionLimitMinutes: (v) => { calls.limit.push(v); return v || 120; },
    isSessionExpired: () => expired,
  };
}

/** Answer the launch the way the router would, then let the deferred session begin run. */
async function answer(r, status, body) {
  r.res.status(status).json(body);
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

// /callback oturumsuz gelir; oyuncu externalPlayerId ile çözülür (DI).
const findPlayer = async (id) => (id === 'u1' ? { _id: 'u1' } : null);

const launch = (over = {}) => ({ method: 'POST', path: '/launch', user: { id: 'u1' }, body: { gameId: 'crash' }, ...over });
const unsignedDebit = (over = {}) => ({ method: 'POST', path: '/callback', user: null, body: { type: 'debit', externalPlayerId: 'u1', amount: 50, bet: 50 }, ...over });
// A debit callback whose signature the CORE layer verified (the only kind this layer acts on).
const debit = (over = {}) => throughSignatureLayer(unsignedDebit(over));

describe('enforceInhouseSessionLimit', () => {
  const findUser = async () => ({ responsibleLimits: { sessionTimeoutMin: null } });

  it('launch: oturum açar ve yeniden başlatma bayrağını req’e yazar', async () => {
    const ss = fakeSessionService();
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, launch());
    assert.equal(r.called, true);
    assert.equal(ss.calls.begin.length, 0, 'nothing is begun before the launch answers');
    await answer(r, 200, { url: 'https://game.example.invalid' });
    assert.equal(r.req.inhouseSessionRestarted, false);
    assert.equal(ss.calls.begin.length, 1);
    assert.equal(ss.calls.begin[0].userId, 'u1');
    assert.equal(ss.calls.begin[0].gameId, 'crash');
  });

  it('launch: tavan aşıldıysa req.inhouseSessionRestarted = true', async () => {
    const ss = fakeSessionService();
    ss.beginInhouseSession = async (a) => { ss.calls.begin.push(a); return { session: {}, restarted: true }; };
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, launch());
    await answer(r, 200, { ok: true });
    assert.equal(r.req.inhouseSessionRestarted, true);
  });

  it('launch: a launch the router refuses (any 4xx/5xx) begins no session', async () => {
    for (const [status, body] of [
      [400, { error: 'INSUFFICIENT_BALANCE', code: 'INSUFFICIENT_BALANCE' }],
      [403, { error: { code: 'RESPONSIBLE_GAMING_LIMIT' } }],
      [503, { error: 'provider down' }],
    ]) {
      const ss = fakeSessionService();
      const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
      const r = await run(mw, launch());
      await answer(r, status, body);
      assert.equal(ss.calls.begin.length, 0, `status ${status}`);
      assert.deepEqual(r.res.body, body, 'the refusal is sent unchanged');
    }
  });

  it('launch: the session is written before the success response is sent', async () => {
    const ss = fakeSessionService();
    let release;
    ss.beginInhouseSession = (a) => new Promise((resolve) => {
      ss.calls.begin.push(a);
      release = () => resolve({ session: {}, restarted: false });
    });
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, launch());
    r.res.json({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ss.calls.begin.length, 1);
    assert.equal(r.res.body, null, 'the response waits for the session');
    release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(r.res.body, { ok: true });
  });

  it('launch: a session ledger failure does not hold back the success response (fail-open)', async () => {
    const ss = fakeSessionService();
    ss.beginInhouseSession = async () => { throw new Error('mongo down'); };
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, launch());
    await answer(r, 200, { ok: true });
    assert.deepEqual(r.res.body, { ok: true });
  });

  it('launch oturumsuz isteği geçirir (kimlik doğrulama route’un işi)', async () => {
    const ss = fakeSessionService();
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, launch({ user: null }));
    assert.equal(r.called, true);
    assert.equal(ss.calls.begin.length, 0);
  });

  it('debit: sayaç güncellenir ve tur geçer', async () => {
    const ss = fakeSessionService({ active: { startedAt: new Date() } });
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, debit());
    assert.equal(r.called, true);
    assert.equal(ss.calls.touch.length, 1);
    assert.equal(ss.calls.touch[0].userId, 'u1');
    assert.equal(ss.calls.touch[0].bet, 50);
  });

  it('debit: oturum tavanı aşıldıysa oturum kapanır ve bahis reddedilir', async () => {
    const ss = fakeSessionService({ active: { startedAt: new Date(Date.now() - 6 * 3600_000) }, expired: true });
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, debit());
    assert.equal(r.called, false);
    assert.equal(r.res.statusCode, 403);
    assert.deepEqual(r.res.body, { approved: false, reason: 'SESSION_LIMIT_REACHED' });
    assert.equal(ss.calls.close.length, 1);
    assert.equal(ss.calls.close[0].reason, 'max_duration');
    assert.equal(ss.calls.touch.length, 0);
  });

  it('debit: oyuncunun kendi limiti platform varsayılanından kısaysa oyuncu limiti uygulanır', async () => {
    const ss = fakeSessionService({ active: { startedAt: new Date() } });
    const mw = enforceInhouseSessionLimit({
      findUser: async () => ({ responsibleLimits: { sessionTimeoutMin: 30 } }),
      findPlayer,
      sessionService: ss,
    });
    await run(mw, debit());
    assert.deepEqual(ss.calls.limit, [30]);
  });

  it('debit: oyuncu çözülemezse bu katman müdahale etmez (RB aşılır, round-limits katmanı devralır)', async () => {
    const ss = fakeSessionService({ active: { startedAt: new Date() } });
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, debit({ body: { type: 'debit' } }));
    assert.equal(r.called, true);
    assert.equal(ss.calls.touch.length, 0);
  });

  it('debit: an unsigned or badly signed callback touches no counter and closes no session', async () => {
    for (const req of [unsignedDebit(), await throughSignatureLayer(unsignedDebit(), false)]) {
      const ss = fakeSessionService({ active: { startedAt: new Date(Date.now() - 6 * 3600_000) }, expired: true });
      const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
      const r = await run(mw, req);
      assert.equal(r.called, true, 'passed on to the router, which refuses it');
      assert.equal(r.res.statusCode, null);
      assert.equal(ss.calls.touch.length, 0);
      assert.equal(ss.calls.close.length, 0);
    }
  });

  it('settle gövdesi oturum denetimine girmez', async () => {
    const ss = fakeSessionService({ expired: true });
    const mw = enforceInhouseSessionLimit({ findUser, findPlayer, sessionService: ss });
    const r = await run(mw, { path: '/callback', user: null, body: { type: 'settle', externalPlayerId: 'u1', payout: 100 } });
    assert.equal(r.called, true);
    assert.equal(r.res.body, null);
  });

  it('limit çözümü DB hatasında varsayılana düşer (fail-open)', async () => {
    const ss = fakeSessionService({ active: { startedAt: new Date() } });
    const mw = enforceInhouseSessionLimit({ findUser: async () => { throw new Error('mongo down'); }, findPlayer, sessionService: ss });
    const r = await run(mw, debit());
    assert.equal(r.called, true);
    assert.deepEqual(ss.calls.limit, [null]);
  });
});