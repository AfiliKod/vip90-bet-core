/**
 * Socket.IO across app servers: the Redis adapter is attached only with REDIS_URL (scale/socketAdapter.js), and
 * per-instance figures go to this instance's clients only (`io.local`, socket/publish.js).
 * Run: node --test server/test/scaleSocket.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachSocketAdapter } from '../src/scale/socketAdapter.js';
import { publishToRoom, publishToTenant } from '../src/socket/publish.js';

function fakeIo() {
  const emitted = [];
  const operator = (scope) => ({
    to: (room) => ({ emit: (event, payload) => emitted.push({ scope, room, event, payload }) }),
    emit: (event, payload) => emitted.push({ scope, room: null, event, payload }),
  });
  const io = { ...operator('cluster'), local: operator('local'), adapter() { throw new Error('no adapter without REDIS_URL'); } };
  return { io, emitted };
}

test('no REDIS_URL: the in-memory adapter stays, nothing is loaded', async () => {
  const { io } = fakeIo();
  const r = await attachSocketAdapter(io, { env: {} });
  assert.equal(r.kind, 'memory');
  await r.close();
});

test('local: true emits to this instance only; the default reaches every instance', () => {
  const { io, emitted } = fakeIo();
  publishToRoom('t:1:clients', 'online:count', { count: 3 }, { io, local: true });
  publishToTenant('winners:new', { x: 1 }, { tenantId: '507f1f77bcf86cd799439011', io });
  assert.deepEqual(emitted.map((e) => [e.scope, e.event]), [['local', 'online:count'], ['cluster', 'winners:new']]);
});

test('an io without `local` (one server, older adapters) falls back to a normal emit', () => {
  const emitted = [];
  const io = { to: (room) => ({ emit: (event) => emitted.push([room, event]) }) };
  publishToRoom('r', 'online:count', {}, { io, local: true });
  assert.deepEqual(emitted, [['r', 'online:count']]);
});
