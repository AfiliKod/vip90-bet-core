// k6 load test for the platform on STAGING. Not run in CI. See README.md before running it.
//
//   k6 run -e BASE_URL=https://<staging-host> tests/load/platform-load.js
//
// Scenarios (each can be switched off with -e <NAME>=off):
//   PUBLIC   unauthenticated reads: PUBLIC_PATHS (default GET /api/health, /api/health/status)
//   SOCKETS  Socket.IO over a raw websocket (Engine.IO v4): main namespace (online count) and /live
//   PLAYERS  authenticated player reads with JWTs from TOKENS_FILE (made by issue-tokens.mjs):
//            PLAYER_PATHS (default GET /api/users/me), and a token refresh every REFRESH_EVERY_S (600)
//   NONCE    POST /api/auth/wallet/nonce: with limits on, checks that the limit holds across instances
// An installed add-on's own read paths go into PUBLIC_PATHS / PLAYER_PATHS (comma-separated, each must answer 2xx).
//
// Sizing (assumptions, override with -e): OPERATORS=25, PLAYERS_PER_OPERATOR=40, SOCKETS_PER_PLAYER=1,
// HOLD=10m. Peak concurrent players = OPERATORS * PLAYERS_PER_OPERATOR.

import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';
import { stagingBaseUrl } from './staging-guard.js';

const { baseUrl, wsBase } = stagingBaseUrl(__ENV);
const on = (name, dflt = 'on') => String(__ENV[name] ?? dflt).toLowerCase() !== 'off';
const num = (name, dflt) => {
  const n = Number(__ENV[name] ?? dflt);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a number`);
  return n;
};

const OPERATORS = num('OPERATORS', 25);
const PLAYERS_PER_OPERATOR = num('PLAYERS_PER_OPERATOR', 40);
const PLAYERS = Math.max(1, Math.round(OPERATORS * PLAYERS_PER_OPERATOR));
const SOCKETS = Math.max(1, Math.round(PLAYERS * num('SOCKETS_PER_PLAYER', 1)));
const HOLD = __ENV.HOLD || '10m';
const RAMP = __ENV.RAMP || '3m';
const THINK_S = num('THINK_S', 5); // seconds between a player's API calls
const SOCKET_HOLD_S = num('SOCKET_HOLD_S', 120);
const GAMES = String(__ENV.GAMES || 'crash,plinko,dice,mines').split(',').map((s) => s.trim()).filter(Boolean);
const paths = (name, dflt) => String(__ENV[name] || dflt).split(',').map((s) => s.trim()).filter((p) => p.startsWith('/'));
const PUBLIC_PATHS = paths('PUBLIC_PATHS', '/api/health,/api/health/status');
const PLAYER_PATHS = paths('PLAYER_PATHS', '/api/users/me');

// Player tokens: one line per player, "<access JWT>\t<refresh JWT>" (made by issue-tokens.mjs against the
// same staging server). Each virtual player needs its own line: a refresh rotates the account's tokens.
const TOKENS = on('PLAYERS') && __ENV.TOKENS_FILE
  ? open(__ENV.TOKENS_FILE).split('\n').map((s) => s.trim()).filter(Boolean).map((line) => {
    const [access, refresh] = line.split('\t');
    return { access, refresh };
  })
  : [];
const playersOn = on('PLAYERS') && TOKENS.length > 0;
const PLAYER_VUS = Math.min(PLAYERS, TOKENS.length);
const REFRESH_EVERY_MS = num('REFRESH_EVERY_S', 600) * 1000; // access tokens live 15 minutes

// ---- metrics ---------------------------------------------------------------------------------------
const wsConnected = new Rate('ws_connected');            // websocket upgrade + Socket.IO connect ack
const wsFirstCount = new Trend('ws_first_online_count', true); // connect → first online:count event
const wsDropped = new Rate('ws_dropped');                // closed by the server before we closed it
const nonceOk = new Counter('nonce_ok');
const nonceLimited = new Counter('nonce_limited');
const nonceError = new Rate('nonce_error');              // anything but 200 / 429
const refreshFailed = new Rate('refresh_failed');        // POST /api/auth/refresh not 200

// ---- scenarios -------------------------------------------------------------------------------------
const scenarios = {};
if (on('PUBLIC')) {
  scenarios.public = {
    executor: 'constant-arrival-rate', exec: 'publicReads',
    rate: num('PUBLIC_RPS', 50), timeUnit: '1s', duration: HOLD,
    preAllocatedVUs: 20, maxVUs: 200, tags: { scenario: 'public' },
  };
}
if (on('SOCKETS')) {
  scenarios.sockets = {
    executor: 'ramping-vus', exec: 'sockets', startVUs: 0,
    stages: [{ duration: RAMP, target: SOCKETS }, { duration: HOLD, target: SOCKETS }, { duration: '1m', target: 0 }],
    gracefulRampDown: `${SOCKET_HOLD_S + 10}s`, tags: { scenario: 'sockets' },
  };
}
if (playersOn) {
  scenarios.players = {
    executor: 'ramping-vus', exec: 'players', startVUs: 0,
    stages: [{ duration: RAMP, target: PLAYER_VUS }, { duration: HOLD, target: PLAYER_VUS }, { duration: '1m', target: 0 }],
    tags: { scenario: 'players' },
  };
}
if (on('NONCE', 'off')) {
  scenarios.nonce = {
    executor: 'per-vu-iterations', exec: 'walletNonce',
    vus: 1, iterations: num('NONCE_REQUESTS', 20), maxDuration: '5m', tags: { scenario: 'nonce' },
  };
}

// Pass/fail. Statuses the API answers on purpose (429 from a limit, 4xx a scenario expects) are not
// counted as failures: each request sets its own expected statuses.
const thresholds = {
  http_req_failed: ['rate<0.01'],
  'http_req_duration{scenario:public}': ['p(95)<200', 'p(99)<800'],
};
if (on('SOCKETS')) {
  Object.assign(thresholds, {
    ws_connected: ['rate>0.99'],
    ws_first_online_count: ['p(95)<1000'],
    ws_dropped: ['rate<0.01'],
  });
}
if (playersOn) {
  thresholds['http_req_duration{scenario:players}'] = ['p(95)<400', 'p(99)<1500'];
  thresholds.refresh_failed = ['rate<0.01'];
}
if (on('NONCE', 'off')) {
  thresholds.nonce_error = ['rate<0.01'];
  // With the limits on, one client IP gets NONCE_LIMIT nonces per window in total, however many
  // instances answer. More means each instance counts on its own (no shared rate-limit store).
  if (on('LIMITS', 'on')) thresholds.nonce_ok = [`count<=${num('NONCE_LIMIT', 5)}`];
}

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
  userAgent: 'platform-loadtest/1 (k6)',
  insecureSkipTLSVerify: on('INSECURE_TLS', 'off'),
};

export function setup() {
  const res = http.get(`${baseUrl}/api/health`, { tags: { endpoint: 'health' } });
  if (res.status !== 200) throw new Error(`${baseUrl}/api/health answered ${res.status}: is BASE_URL right?`);
  if (on('PLAYERS') && !playersOn) console.warn('PLAYERS skipped: set TOKENS_FILE (see README.md)');
  if (playersOn && TOKENS.length < PLAYERS) console.warn(`only ${TOKENS.length} token(s) for ${PLAYERS} players: players capped at ${TOKENS.length}`);
  console.log(`target ${baseUrl}: ${PLAYERS} players (${OPERATORS} operators x ${PLAYERS_PER_OPERATOR}), ${SOCKETS} sockets, hold ${HOLD}`);
  return { version: res.json('version') };
}

const ok2xx = http.expectedStatuses({ min: 200, max: 299 });

// ---- PUBLIC ----------------------------------------------------------------------------------------
export function publicReads() {
  const path = PUBLIC_PATHS[Math.floor(Math.random() * PUBLIC_PATHS.length)];
  const r = http.get(`${baseUrl}${path}`, { tags: { endpoint: path }, responseCallback: ok2xx });
  check(r, { 'public read 2xx': (x) => x.status >= 200 && x.status < 300 });
}

// ---- SOCKETS (Engine.IO v4 / Socket.IO v4 over a raw websocket) --------------------------------------
// Packets: "0{...}" open, "2" ping (answer "3"), "40" connect to "/", "40/live," connect to /live,
// "42[...]" event on "/", "42/live,[...]" event on /live.
export function sockets() {
  const url = `${wsBase}/socket.io/?EIO=4&transport=websocket`;
  const started = Date.now();
  let connectedMain = false;
  let gotCount = false;
  let weClosed = false;
  const res = ws.connect(url, { tags: { endpoint: 'socket' } }, (socket) => {
    socket.on('message', (msg) => {
      if (msg === '2') { socket.send('3'); return; }
      if (msg.startsWith('0')) { socket.send('40'); socket.send('40/live,'); return; }
      if (msg.startsWith('40{') || msg === '40') { connectedMain = true; return; }
      if (msg.startsWith('40/live,')) {
        socket.send(`42/live,${JSON.stringify(['live:subscribe', { gameId: GAMES[exec.vu.idInTest % GAMES.length] }])}`);
        return;
      }
      if (msg.startsWith('42[') && msg.includes('"online:count"') && !gotCount) {
        gotCount = true;
        wsFirstCount.add(Date.now() - started);
      }
      if (msg.startsWith('44')) console.warn(`socket.io connect refused: ${msg.slice(0, 200)}`);
    });
    socket.on('error', (e) => { if (!weClosed) console.warn(`ws error: ${e.error()}`); });
    socket.on('close', () => { if (!weClosed) wsDropped.add(1); });
    socket.setTimeout(() => { weClosed = true; wsDropped.add(0); socket.close(); }, SOCKET_HOLD_S * 1000);
  });
  const upgraded = res && res.status === 101;
  wsConnected.add(upgraded && connectedMain);
  check(res, { 'ws upgraded (101)': () => upgraded, 'socket.io connected': () => connectedMain });
  sleep(1);
}

// ---- PLAYERS ---------------------------------------------------------------------------------------
// Per-VU state (k6 gives every VU its own copy of the module): this player's tokens.
let me = null;

function refreshTokens() {
  const r = http.post(`${baseUrl}/api/auth/refresh`, null, {
    headers: { Cookie: `refreshToken=${me.refresh}` }, tags: { endpoint: 'refresh' }, responseCallback: ok2xx,
  });
  const cookie = r.cookies.refreshToken && r.cookies.refreshToken[0];
  const ok = r.status === 200 && Boolean(r.json('accessToken')) && Boolean(cookie);
  refreshFailed.add(!ok);
  if (ok) Object.assign(me, { access: r.json('accessToken'), refresh: cookie.value, at: Date.now() });
  return ok;
}

export function players() {
  if (!me) me = { ...TOKENS[(exec.vu.idInTest - 1) % TOKENS.length], at: 0 };
  // The refresh rotates the account's token version on one instance; the next read may land on another
  // instance, whose cached version must not reject the new token (middleware/auth.js minVersion).
  if (Date.now() - me.at > REFRESH_EVERY_MS && !refreshTokens()) { sleep(THINK_S); return; }
  const headers = () => ({ Authorization: `Bearer ${me.access}`, 'Content-Type': 'application/json' });
  const get = (path, endpoint) => http.get(`${baseUrl}${path}`, { headers: headers(), tags: { endpoint }, responseCallback: ok2xx });

  for (const path of PLAYER_PATHS) {
    check(get(path, path), { 'player read 2xx': (x) => x.status >= 200 && x.status < 300 });
    sleep(THINK_S * (0.5 + Math.random()) / PLAYER_PATHS.length);
  }
}

// ---- NONCE -----------------------------------------------------------------------------------------
export function walletNonce() {
  const address = `0x${'5a'.repeat(10)}${(exec.scenario.iterationInTest + 1).toString(16).padStart(20, '0')}`;
  const r = http.post(`${baseUrl}/api/auth/wallet/nonce`, JSON.stringify({ address }), {
    headers: { 'Content-Type': 'application/json' }, tags: { endpoint: 'wallet_nonce' },
    responseCallback: http.expectedStatuses(200, 429),
  });
  nonceOk.add(r.status === 200 ? 1 : 0); // add 0 too, so the metric exists when every request is limited
  nonceLimited.add(r.status === 429 ? 1 : 0);
  nonceError.add(r.status !== 200 && r.status !== 429);
  sleep(0.2);
}
