# Load test (staging only)

`platform-load.js` is a [k6](https://k6.io/) script that puts the platform server under player-like load: HTTP
reads, Socket.IO connections and authenticated player reads with token refreshes. It is not run in CI and must only
ever be pointed at a **staging** server. It is written for the multi-server setup
([02 — Configuration § Several app servers](../../docs/product/02-yapilandirma.md#several-app-servers)) but runs
against one server too.

## Staging only

- `BASE_URL` is required; nothing in these files names a host.
- `staging-guard.js` refuses a host unless one of its labels says it is not production (`staging`, `stage`, `stg`,
  `test`, `load`, `perf`, `local`) or it is a loopback address. For any other non-production host, set
  `ALLOW_HOST` to exactly that host for the run.
- Staging must look like the production topology you want to measure: the same number of web instances behind the
  same load balancer, `REDIS_URL` set, one `ROLE=worker` process.
- All virtual players come from the load generator's IP, and the API limits count per IP (the global limit is
  1 200 requests per 15 minutes). So the throughput runs (`public`, `sockets`, `players`) need the staging server's
  limits off: `E2E_TEST=true` in its environment and a restart. The `nonce` run needs them on. Turn them back on
  after the run. With the limits off the Redis rate-limit store is not under load; the `nonce` run checks it is
  shared.
- Tell whoever watches staging alerts before you start: the run creates player accounts and can trip the rate
  limits and the alert channels.

## Scenarios

| Scenario | Switch | What it does | Covers |
|---|---|---|---|
| `public` | `PUBLIC=on` (default) | `PUBLIC_RPS` (50) requests/s spread over `PUBLIC_PATHS` (default `/api/health,/api/health/status`) | the cheap paths and the load balancer |
| `sockets` | `SOCKETS=on` (default) | one websocket per virtual player: Engine.IO v4 handshake, connects to `/` and `/live`, subscribes to a game's live feed (`GAMES`), answers pings, holds for `SOCKET_HOLD_S` (120 s), reconnects | Socket.IO capacity, the Redis adapter, sticky-session / websocket-only setup |
| `players` | `PLAYERS=on` and `TOKENS_FILE` | each virtual player uses its own account's tokens and reads `PLAYER_PATHS` (default `/api/users/me`) every `THINK_S` (5) s ± 50 %; it refreshes its access token every `REFRESH_EVERY_S` (600) s | authenticated reads, MongoDB, and the token refresh across instances (the refresh lands on one instance, the next read on another) |
| `nonce` | `NONCE=on` | `NONCE_REQUESTS` (20) wallet sign-in nonces from the load generator's IP | the shared rate-limit store: with the limits on, at most `NONCE_LIMIT` (5) succeed in total, however many instances answer |

An installed add-on's read paths can be added with `PUBLIC_PATHS` / `PLAYER_PATHS` (comma-separated; each must
answer 2xx for the account). Writes (bets, deposits) are not covered.

## Sizing assumptions

Assumptions, not measurements. Change them with `-e`.

| Parameter | Default | Meaning |
|---|---|---|
| `OPERATORS` | 25 | operators on the platform |
| `PLAYERS_PER_OPERATOR` | 40 | concurrent players per operator at peak |
| `SOCKETS_PER_PLAYER` | 1 | open Socket.IO connections per player (a second tab doubles it) |
| `THINK_S` | 5 | seconds between a player's API calls |
| `RAMP` / `HOLD` | `3m` / `10m` | ramp-up time, then time at peak |

Defaults: 1 000 concurrent players and 1 000 sockets plus 50 public requests/s. Run a smaller step first
(`-e OPERATORS=5`), then the default, then a stress step (`-e PLAYERS_PER_OPERATOR=100`) to find where the
thresholds break.

## Pass / fail

k6 exits non-zero when a threshold fails.

| Metric | Threshold |
|---|---|
| `http_req_failed` (statuses a request does not expect; 429 on the nonce scenario is expected) | < 1 % |
| `http_req_duration{scenario:public}` | p95 < 200 ms, p99 < 800 ms |
| `http_req_duration{scenario:players}` | p95 < 400 ms, p99 < 1 500 ms |
| `refresh_failed` (a token refresh not answered 200 with new tokens) | < 1 % |
| `ws_connected` (upgrade and Socket.IO connect ack) | > 99 % |
| `ws_first_online_count` (connect to the first `online:count` event) | p95 < 1 000 ms |
| `ws_dropped` (the server closed a socket before the script did) | < 1 % |
| `nonce_ok` (with `NONCE=on`, `LIMITS=on`) | ≤ `NONCE_LIMIT` |
| `nonce_error` (anything but 200 / 429) | < 1 % |

Also watch the servers while it runs: CPU and memory per instance, MongoDB and Redis latency, event-loop lag, the
`[scale]` and `[job-lease]` log lines, and that no `job_lease_lost` / `job_lease_orphaned` alert fires.

## Player tokens

The `players` scenario needs one account per virtual player (the run caps players at the number of lines).
`issue-tokens.mjs` signs in fresh, random, unfunded wallets with the wallet sign-in and writes each account's access
and refresh token on one line (the wallet keys are not kept):

```sh
(cd server && npm ci)   # the helper uses ethers from server/node_modules
BASE_URL=https://<staging-host> COUNT=1000 OUT=tests/load/tokens.txt node tests/load/issue-tokens.mjs
```

- The wallet-nonce limit allows 5 nonces per IP per 15 minutes: run the helper while the staging server has its
  limits off (see "Staging only").
- Access tokens live 15 minutes; the script refreshes each player's token at its first iteration and then every
  `REFRESH_EVERY_S`. A refresh rotates the account's tokens, so a file is good for **one run**: make a new one
  (new accounts) for the next run.
- `tokens.txt` is ignored by git; delete it after the run.

## Running

```sh
# smoke: 1 operator, 1 minute (staging limits off)
k6 run -e BASE_URL=https://<staging-host> -e OPERATORS=1 -e HOLD=1m -e RAMP=30s tests/load/platform-load.js

# full: public + sockets + players (staging limits off)
k6 run -e BASE_URL=https://<staging-host> -e TOKENS_FILE=tokens.txt \
  --summary-export tests/load/summary.json tests/load/platform-load.js

# rate limit across instances (staging limits ON, nothing else)
k6 run -e BASE_URL=https://<staging-host> -e PUBLIC=off -e SOCKETS=off -e PLAYERS=off -e NONCE=on \
  tests/load/platform-load.js
```

The rate-limit run proves the limit is shared only if the requests reach more than one instance. If the balancer
keeps one client on one instance, run it once against each instance's own address (with `ALLOW_HOST`) within 15
minutes instead: the first run gets 5 nonces, the later ones only 429s (`-e NONCE_LIMIT=0` makes that the
threshold). Wait 15 minutes after any earlier nonce request from the same IP.

`TOKENS_FILE` is read relative to `platform-load.js` (or give an absolute path). For more than a few thousand
sockets run k6 from several machines and raise the load generator's open-file limit (`ulimit -n`). Self-signed
staging certificates: `-e INSECURE_TLS=on`.
