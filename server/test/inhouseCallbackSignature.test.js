// CORE's signature check for the in-house wallet callback (middleware/inhouseCallbackSignature.js):
// which requests it examines, what it marks, and the verifier app.js builds from the add-on.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  verifyInhouseCallback, isInhouseCallbackVerified, createInhouseCallbackVerifier,
} from '../src/middleware/inhouseCallbackSignature.js';

async function pass(mw, req) {
  let nextArg = 'not called';
  await mw(req, {}, (e) => { nextArg = e; });
  return nextArg;
}

describe('verifyInhouseCallback', () => {
  it('marks a callback the verifier accepts and passes the operator key from the path', async () => {
    const seen = [];
    const mw = verifyInhouseCallback({ verify: async (req, ctx) => { seen.push(ctx.operatorKey); return true; } });
    for (const path of ['/callback', '/CALLBACK/', '/callback/op-key', '/callback/op%2Dkey/']) {
      const req = { method: 'POST', path };
      assert.equal(await pass(mw, req), undefined);
      assert.equal(isInhouseCallbackVerified(req), true, path);
    }
    assert.deepEqual(seen, [undefined, undefined, 'op-key', 'op-key']);
  });

  it('never answers: a refused, failing or truthy-but-not-true verification only leaves the request unmarked', async () => {
    for (const verify of [async () => false, async () => { throw new Error('db down'); }, async () => 'yes']) {
      const req = { method: 'POST', path: '/callback' };
      assert.equal(await pass(verifyInhouseCallback({ verify }), req), undefined);
      assert.equal(isInhouseCallbackVerified(req), false);
    }
  });

  it('does not examine other routes, other methods, or run without a verifier', async () => {
    let calls = 0;
    const mw = verifyInhouseCallback({ verify: async () => { calls += 1; return true; } });
    for (const req of [
      { method: 'POST', path: '/launch' },
      { method: 'POST', path: '/callback/a/b' },
      { method: 'POST', path: '/callbacks' },
      { method: 'GET', path: '/callback' },
      { method: 'POST', path: '/callback/%E0%A4%A' },
    ]) {
      await pass(mw, req);
      assert.equal(isInhouseCallbackVerified(req), false, `${req.method} ${req.path}`);
    }
    assert.equal(calls, 0);
    const req = { method: 'POST', path: '/callback' };
    await pass(verifyInhouseCallback(), req);
    assert.equal(isInhouseCallbackVerified(req), false);
  });

  it('a planted marker-like property is not trusted', () => {
    assert.equal(isInhouseCallbackVerified({ inhouseCallbackVerified: true, verified: true }), false);
  });
});

describe('createInhouseCallbackVerifier', () => {
  const secret = 'operator-wallet-callback-secret';
  const signed = (body, key = secret) => {
    const rawBody = JSON.stringify(body);
    const timestamp = Date.now();
    return {
      rawBody,
      headers: { 'x-timestamp': String(timestamp), 'x-signature': createHmac('sha256', key).update(`${timestamp}.${rawBody}`).digest('hex') },
    };
  };

  it('requires its dependencies', () => {
    assert.throws(() => createInhouseCallbackVerifier({}), /required/);
  });

  it('looks the operator up by the path key, else the default key, and refuses an unknown operator', async () => {
    const looked = [];
    const verify = createInhouseCallbackVerifier({
      verifySignature: (s) => s === secret,
      findOperator: async (key) => { looked.push(key); return key === 'unknown' ? null : { walletCallbackSecret: secret }; },
      defaultOperatorKey: 'default-op',
    });
    assert.equal(await verify({ headers: {} }, {}), true);
    assert.equal(await verify({ headers: {} }, { operatorKey: 'op-key' }), true);
    assert.equal(await verify({ headers: {} }, { operatorKey: 'unknown' }), false);
    assert.deepEqual(looked, ['default-op', 'op-key', 'unknown']);
  });

  const addOnVerifier = new URL('../src/premium/inhouse-provider/engine/services/hmacSign.js', import.meta.url);
  it('with the in-house add-on\'s own verifier: valid, tampered, wrong-secret and stale signatures', { skip: !existsSync(addOnVerifier) && 'in-house add-on not installed' }, async () => {
    const { verifySignature } = await import(addOnVerifier.href);
    const verify = createInhouseCallbackVerifier({
      verifySignature,
      findOperator: async () => ({ walletCallbackSecret: secret }),
      defaultOperatorKey: 'default-op',
    });
    const body = { type: 'debit', txnId: 't1', externalPlayerId: 'u1', amount: 5 };
    assert.equal(await verify(signed(body)), true);
    const tampered = signed(body);
    tampered.rawBody = tampered.rawBody.replace('"amount":5', '"amount":6');
    assert.equal(await verify(tampered), false);
    assert.equal(await verify(signed(body, 'another-secret')), false);
    const stale = signed(body);
    const old = Date.now() - 10 * 60 * 1000;
    stale.headers = { 'x-timestamp': String(old), 'x-signature': createHmac('sha256', secret).update(`${old}.${stale.rawBody}`).digest('hex') };
    assert.equal(await verify(stale), false);
    assert.equal(await verify({ rawBody: stale.rawBody, headers: {} }), false);
  });
});
