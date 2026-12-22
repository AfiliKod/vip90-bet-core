/**
 * A fake node-redis client for the shared-store tests: the commands and Lua scripts scale/sharedStore.js sends,
 * on a Map with an injectable clock, plus pub/sub between this client and its subscribers. Several stores built
 * on one fake stand for several app servers sharing one Redis.
 */
import assert from 'node:assert/strict';
import { REDIS_SCRIPTS } from '../../src/scale/sharedStore.js';

/** A fake node-redis client: the commands and scripts sharedStore.js sends, on a Map with a fake clock. */
export function fakeRedis({ now = Date.now } = {}) {
  const data = new Map(); // key → { value, expiresAt|null }
  const live = (k) => { const e = data.get(k); if (!e) return null; if (e.expiresAt != null && e.expiresAt <= now()) { data.delete(k); return null; } return e; };
  const pttl = (k) => { const e = live(k); if (!e) return -2; return e.expiresAt == null ? -1 : e.expiresAt - now(); };
  const published = [];
  const channels = new Map(); // channel → Set<listener>
  const scripts = {
    [REDIS_SCRIPTS.take]: ([k]) => { const e = live(k); data.delete(k); return e ? e.value : null; },
    [REDIS_SCRIPTS.takeIf]: ([k], [v]) => { const e = live(k); if (e && e.value === v) { data.delete(k); return 1; } return 0; },
    [REDIS_SCRIPTS.incr]: ([k], [ttl]) => {
      const e = live(k);
      const c = (e ? Number(e.value) : 0) + 1;
      data.set(k, { value: String(c), expiresAt: e ? e.expiresAt : (Number(ttl) > 0 ? now() + Number(ttl) : null) });
      return [c, pttl(k)];
    },
    [REDIS_SCRIPTS.decr]: ([k]) => { const e = live(k); if (!e) return 0; const c = Math.max(0, Number(e.value) - 1); e.value = String(c); return c; },
    [REDIS_SCRIPTS.extend]: ([k], [v, ttl]) => { const e = live(k); if (e && e.value === v) { e.expiresAt = now() + Number(ttl); return 1; } return 0; },
  };
  return {
    data, published,
    /** A subscriber-mode client on this fake Redis (`client.duplicate()` in node-redis). */
    subscriber() {
      return {
        async subscribe(channel, listener) {
          if (!channels.has(channel)) channels.set(channel, new Set());
          channels.get(channel).add(listener);
        },
        async unsubscribe(channel, listener) { channels.get(channel)?.delete(listener); },
      };
    },
    async sendCommand(args) {
      for (const a of args) assert.equal(typeof a, 'string', 'every argument is sent as a string');
      const [cmd, ...rest] = args;
      switch (cmd) {
        case 'GET': return live(rest[0])?.value ?? null;
        case 'DEL': return data.delete(rest[0]) ? 1 : 0;
        case 'SET': {
          const [k, v, ...opts] = rest;
          const nx = opts.includes('NX');
          const px = opts.includes('PX') ? Number(opts[opts.indexOf('PX') + 1]) : null;
          if (nx && live(k)) return null;
          data.set(k, { value: v, expiresAt: px ? now() + px : null });
          return 'OK';
        }
        case 'EVAL': {
          const [script, n, ...more] = rest;
          const fn = scripts[script];
          assert.ok(fn, 'a known script');
          return fn(more.slice(0, Number(n)), more.slice(Number(n)));
        }
        case 'PUBLISH': {
          published.push(rest);
          const listeners = [...(channels.get(rest[0]) || [])];
          setImmediate(() => { for (const l of listeners) l(rest[1]); });
          return listeners.length;
        }
        default: throw new Error(`fake redis: ${cmd} not implemented`);
      }
    },
  };
}

