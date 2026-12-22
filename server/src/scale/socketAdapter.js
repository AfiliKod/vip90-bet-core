/**
 * Socket.IO across app servers: with `REDIS_URL` set, the Redis adapter (`@socket.io/redis-adapter`)
 * carries every broadcast (`io.emit`, `io.to(room).emit`, every namespace) to the clients of every
 * instance, so a balance update emitted by the instance that handled a request reaches the player's
 * socket on another instance (the per-tenant rooms `t:<tenantId>:…` work unchanged: the adapter carries
 * room broadcasts). Without `REDIS_URL` nothing is loaded and the default in-memory adapter stays (one
 * server, unchanged). Per-instance figures (the online count) use `io.local` (socket/publish.js).
 *
 * Call it before any namespace is used (server.js does, right after creating the server).
 * The load balancer must keep a client on one instance for the HTTP long-polling handshake (sticky
 * sessions), or clients must use the websocket transport only (docs/product/02-yapilandirma.md, "Several app servers").
 */
import { sharedStoreKind } from './sharedStore.js';

/**
 * @param {import('socket.io').Server} io
 * @param {object} [opts]
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @returns {Promise<{ kind: 'memory'|'redis', close(): Promise<void> }>}
 */
export async function attachSocketAdapter(io, { env = process.env } = {}) {
  if (sharedStoreKind(env) !== 'redis') return { kind: 'memory', close: async () => {} };
  const [{ createAdapter }, { connectRedis, redisKeyPrefix }] = await Promise.all([
    import('@socket.io/redis-adapter'),
    import('./redis.js'),
  ]);
  const pub = await connectRedis({ role: 'socket-pub' });
  const sub = await connectRedis({ role: 'socket-sub', from: pub });
  io.adapter(createAdapter(pub, sub, { key: `${redisKeyPrefix(env)}socket.io` }));
  console.log('[socket] Redis adapter attached: broadcasts reach the clients of every instance');
  return {
    kind: 'redis',
    close: async () => { await Promise.allSettled([pub.quit(), sub.quit()]); },
  };
}
