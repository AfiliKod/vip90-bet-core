// The error handler logs a 5xx (redacting URLs, which can carry credentials) and stays quiet on a 4xx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorHandler, redactUrls } from '../src/middleware/error.js';

const run = (err, req = { method: 'POST', originalUrl: '/api/nc/sessions/open?x=1' }) => {
  const lines = []; const orig = console.error; console.error = (...a) => lines.push(a.join(' '));
  const res = { status(s) { this.s = s; return this; }, json(b) { this.b = b; return this; } };
  try { errorHandler(err, req, res, () => {}); } finally { console.error = orig; }
  return { res, lines };
};

test('a 5xx is logged with method, path (no query) and a redacted message; the response is unchanged', () => {
  const { res, lines } = run(new Error('HTTP request failed. URL: https://arb-sepolia.example.io/v2/SECRETKEY123?apikey=zz'));
  assert.equal(res.s, 500);
  assert.equal(res.b.error.code, 'SERVER_ERROR');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[error\] 500 SERVER_ERROR POST \/api\/nc\/sessions\/open: HTTP request failed\. URL: https:\/\/arb-sepolia\.example\.io\/…/);
  assert.doesNotMatch(lines[0], /SECRETKEY123|apikey|x=1/);
  assert.doesNotMatch(res.b.error.message, /SECRETKEY123|apikey/, 'the client does not get the key either');
});

test('a 4xx is not logged and its message is unchanged', () => {
  const { res, lines } = run(Object.assign(new Error('bad https://x.example/a'), { status: 400, code: 'BAD_SIGNATURE' }));
  assert.equal(res.s, 400);
  assert.equal(res.b.error.message, 'bad https://x.example/a');
  assert.deepEqual(lines, []);
});

test('redactUrls keeps origins only, credentials included', () => {
  assert.equal(redactUrls('see https://user:pw@h.example:8545/k?q=1 and wss://x.example/ws'), 'see https://h.example:8545/… and wss://x.example/…');
});
