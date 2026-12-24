/**
 * Redis connections for a deployment with several app servers (`REDIS_URL`). Without `REDIS_URL` nothing here runs
 * and the `redis` package is never loaded.
 *
 * Each role gets its own connection: the shared store's commands, the store's pub/sub subscriber, and
 * the Socket.IO adapter's publisher and subscriber (a client in subscriber mode can run no other command).
 *
 * - `REDIS_URL`                 redis://[:password@]host:port[/db] or rediss:// for TLS
 * - `REDIS_KEY_PREFIX`          prefix of every key and channel (default `vip90:`), so one Redis can
 *                               serve staging and production without collisions
 * - `REDIS_CONNECT_TIMEOUT_MS`  how long boot waits for the first connection (default 10 s)
 *
 * Commands are not queued while disconnected (`disableOfflineQueue`): a request that needs Redis fails
 * at once instead of hanging until a reconnect; the client keeps reconnecting in the background.
 * The URL is never logged (it may carry a password).
 */
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

export function redisKeyPrefix(env = process.env) {
  const p = (env.REDIS_KEY_PREFIX ?? '').trim();
  return p || 'vip90:';
}

function connectTimeoutMs(env = process.env) {
  const n = Number(env.REDIS_CONNECT_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CONNECT_TIMEOUT_MS;
}

/**
 * A connected node-redis client.
 * @param {object} [opts]
 * @param {string} [opts.role]  for logs only
 * @param {object} [opts.from]  duplicate this client's options instead of building from `REDIS_URL`
 * @param {string} [opts.url]
 */
export async function connectRedis({ role = 'main', from = null, url = process.env.REDIS_URL } = {}) {
  if (!from && !url) throw new Error('REDIS_URL is not set');
  const { createClient } = await import('redis');
  const options = {
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: connectTimeoutMs(),
      // Back off up to 3 s between reconnects; never give up (the instance stays up and recovers).
      reconnectStrategy: (retries) => Math.min(100 * (retries + 1), 3_000),
    },
  };
  const client = from ? from.duplicate() : createClient(options);
  let lastLog = 0;
  client.on('error', (e) => {
    // A dropped connection emits an error per reconnect attempt: log at most every 30 s per role.
    const t = Date.now();
    if (t - lastLog < 30_000) return;
    lastLog = t;
    console.error(`[redis:${role}] ${e?.code || ''} ${e?.message || e}`.trim());
  });
  client.on('ready', () => console.log(`[redis:${role}] connected`));
  const timeout = connectTimeoutMs();
  let timer;
  try {
    await Promise.race([
      client.connect(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Redis (${role}) not reachable within ${timeout} ms`)), timeout);
      }),
    ]);
  } catch (e) {
    Promise.resolve().then(() => client.disconnect()).catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
  return client;
}
