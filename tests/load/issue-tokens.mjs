// Makes the player JWTs the k6 PLAYERS scenario uses: N fresh throwaway wallets sign in to the STAGING
// server with the wallet login (POST /api/auth/wallet/nonce, sign, POST /api/auth/wallet/login), which
// creates a player account per wallet. Writes one line per player: the access token, a tab and the refresh
// token (the k6 script refreshes the 15-minute access token with it). Not run in CI.
// Needs a server where wallet sign-in creates accounts (Web3 login on, no geo-block for the load generator's IP).
//
//   BASE_URL=https://<staging-host> COUNT=1000 OUT=tests/load/tokens.txt node tests/load/issue-tokens.mjs
//
// The wallets are random and unfunded and their keys are not kept: the tokens can read,
// never move money. The wallet-nonce limit (5 per 15 minutes per IP) applies unless the staging server
// runs with its limits off for the setup (README.md). Refresh tokens last 7 days.

import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { stagingBaseUrl } from './staging-guard.js';

// ethers is a server dependency: resolve it from server/ (run `npm ci` there first).
const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { Wallet } = await import(requireFromServer.resolve('ethers'));

const { baseUrl } = stagingBaseUrl(process.env);
const count = Number(process.env.COUNT || 100);
const out = process.env.OUT || 'tests/load/tokens.txt';
const concurrency = Number(process.env.CONCURRENCY || 5);
if (!Number.isInteger(count) || count < 1) throw new Error('COUNT must be a positive integer');

async function post(path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'platform-loadtest/1' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} ${res.status}: ${json?.error?.code || json?.error?.message || ''}`);
  const cookie = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith('refreshToken='));
  return { ...json, refreshToken: cookie ? cookie.slice('refreshToken='.length).split(';')[0] : null };
}

async function issueOne() {
  const account = Wallet.createRandom();
  const { message } = await post('/api/auth/wallet/nonce', { address: account.address });
  const signature = await account.signMessage(message);
  const login = await post('/api/auth/wallet/login', { address: account.address, signature, message, walletType: 'unknown' });
  if (!login.accessToken || !login.refreshToken) throw new Error('login answered without tokens (2FA?)');
  return `${login.accessToken}\t${login.refreshToken}`;
}

const tokens = [];
let next = 0;
let failed = 0;
await Promise.all(Array.from({ length: Math.min(concurrency, count) }, async () => {
  while (next < count) {
    next += 1;
    try { tokens.push(await issueOne()); } catch (e) {
      failed += 1;
      console.error(`token ${next}: ${e.message}`);
      if (/429/.test(e.message)) { console.error('rate limited: see README.md "Player tokens"'); next = count; }
    }
  }
}));
writeFileSync(out, `${tokens.join('\n')}\n`, { mode: 0o600 });
console.log(`${tokens.length} token(s) written to ${out}, ${failed} failed`);
if (!tokens.length) process.exitCode = 1;
