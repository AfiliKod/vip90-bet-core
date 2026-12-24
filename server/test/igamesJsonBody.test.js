// POST /api/igames/games answered 500 "stream is not readable" (body-parser jsonParser → raw-body) at page load.
// The body is never read twice: every JSON parser marks the request parsed, and the stream was already destroyed
// because the browser cancelled the request (a reload or navigation at page load) while it waited in the async
// layers in front of the parser (tenant host, product mode, rate limits). raw-body reports that as a 500.
//
// The REAL app, TENANCY_MODE=multi, over HTTP with the tenant Host header: a JSON post to the route answers
// without a 5xx on a tenant where the casino module is installed, where it is not, and where the tenant's product
// mode disables it; a cancelled post logs no server error; a second read of a live stream stays a logged 500.
const savedEnv = {};
for (const key of ['NODE_ENV', 'TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'CLIENT_URL']) savedEnv[key] = process.env[key];
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.CLIENT_URL = 'https://platform.igames-body.example.com';
process.env.JWT_SECRET ||= 'igames-body-player-secret';
process.env.JWT_REFRESH_SECRET ||= 'igames-body-refresh-secret';
process.env.JWT_STAFF_SECRET ||= 'igames-body-staff-secret';

import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';

const { default: Tenant } = await import('../src/models/Tenant.js');
const { default: Domain } = await import('../src/models/Domain.js');
const { createApp } = await import('../src/app.js');
const { createExtensionRegistry } = await import('../src/extensions/registry.js');
const { clearDomainHostCache } = await import('../src/middleware/tenantHost.js');
const { errorHandler, isClientAbortedBody } = await import('../src/middleware/error.js');

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_igames_json_body';
const CUSTODIAL = new mongoose.Types.ObjectId();
const NONCUSTODIAL = new mongoose.Types.ObjectId();
const HOSTS = { custodial: 'casino.igames-body.example.com', noncustodial: 'chain.igames-body.example.com' };
const BODY = JSON.stringify({ lang: 'tr', provider_id: 1 });

// A product module shaped like NC: its tenants' product mode disables the custodial casino prefix.
const registry = createExtensionRegistry({ findTenant: (id) => Tenant.findById(id).select('entitlements').lean() });
registry.register({
  key: 'body-nc-test',
  productMode: (tenant) => (tenant?.entitlements?.modules?.includes('body-nc-test')
    ? { mode: 'noncustodial', disabledApiPrefixes: ['/api/igames'] } : null),
});

// Stand-in for the casino aggregator router: echoes the parsed body.
const casinoRouter = express.Router();
casinoRouter.post('/games', (req, res) => res.json({ data: [], body: req.body }));

const servers = {};
const errorLines = [];
let restoreConsole;

function post(port, host, path = '/api/igames/games') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: {
      host, 'content-type': 'application/json', 'content-length': Buffer.byteLength(BODY),
    } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(BODY);
  });
}

/** The browser's cancel: the whole request is sent, then the connection closes before any answer. */
async function cancelledPost(port, host) {
  const socket = net.connect(port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  const closed = new Promise((resolve) => socket.once('close', resolve));
  socket.write(`POST /api/igames/games HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\n`
    + `Content-Length: ${Buffer.byteLength(BODY)}\r\n\r\n${BODY}`);
  socket.destroy();
  await closed;
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return server;
}

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  clearDomainHostCache();
  await Tenant.create([
    { _id: CUSTODIAL, key: 'body-casino', name: 'Body Casino', status: 'active' },
    { _id: NONCUSTODIAL, key: 'body-chain', name: 'Body Chain', status: 'active', entitlements: { modules: ['body-nc-test'] } },
  ]);
  await Domain.create([
    { host: HOSTS.custodial, tenantId: CUSTODIAL, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
    { host: HOSTS.noncustodial, tenantId: NONCUSTODIAL, isPrimary: true, purpose: 'player', verifiedAt: new Date() },
  ]);
  servers.installed = await listen(createApp({ extensionRegistry: registry, gameRouters: { igames: casinoRouter } }));
  servers.absent = await listen(createApp({ extensionRegistry: registry, gameRouters: { igames: null } }));
  const original = console.error;
  console.error = (...args) => { errorLines.push(args.join(' ')); };
  restoreConsole = () => { console.error = original; };
});

after(async () => {
  restoreConsole?.();
  for (const server of Object.values(servers)) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  clearDomainHostCache();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('a JSON post answers without a 5xx whether the casino module is installed, absent or disabled for the tenant', async () => {
  const installed = servers.installed.address().port;
  const absent = servers.absent.address().port;

  const ok = await post(installed, HOSTS.custodial);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.body, { lang: 'tr', provider_id: 1 }, 'the body is parsed once and reaches the router');

  const missing = await post(absent, HOSTS.custodial);
  assert.equal(missing.status, 503);
  assert.equal(missing.body.error, 'MODULE_NOT_INSTALLED');

  for (const port of [installed, absent]) {
    const disabled = await post(port, HOSTS.noncustodial);
    assert.equal(disabled.status, 410);
    assert.equal(disabled.body.error.code, 'CUSTODIAL_DISABLED');
  }
  assert.deepEqual(errorLines.filter((line) => line.startsWith('[error]')), []);
});

test('a post the client cancels while it waits for the tenant lookup logs no server error', async () => {
  for (const [name, server] of Object.entries(servers)) {
    for (const host of Object.values(HOSTS)) {
      clearDomainHostCache(); // the host lookup goes to the database: the cancel lands before the parser runs
      await cancelledPost(server.address().port, host);
    }
    // Let the server finish the requests it was still holding.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(errorLines.filter((line) => line.startsWith('[error]')), [], name);
  }
});

test('the abort reading needs a closed request: a second read of a live stream stays a logged 500', () => {
  const notReadable = Object.assign(new Error('stream is not readable'), { status: 500, type: 'stream.not.readable' });
  const live = Object.assign(Readable.from([]), { method: 'POST', originalUrl: '/api/igames/games' });
  const gone = { method: 'POST', originalUrl: '/api/igames/games', destroyed: true };
  assert.equal(isClientAbortedBody(notReadable, live), false);
  assert.equal(isClientAbortedBody(notReadable, gone), true);
  assert.equal(isClientAbortedBody(Object.assign(new Error('x'), { status: 500 }), gone), false);

  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  const response = () => ({ status(s) { this.s = s; return this; }, json(b) { this.b = b; return this; } });
  try {
    const a = response();
    errorHandler(notReadable, live, a, () => {});
    assert.equal(a.s, 500);
    const b = response();
    errorHandler(notReadable, gone, b, () => {});
    assert.equal(b.s, 400);
    assert.equal(b.b.error.code, 'REQUEST_ABORTED');
  } finally { console.error = original; }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[error\] 500 SERVER_ERROR POST \/api\/igames\/games: stream is not readable/);
});
