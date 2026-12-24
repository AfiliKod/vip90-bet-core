/**
 * UF-1: page load, the chat socket and ordinary requests share one token refresh.
 *
 * Reloading after the access token expired used to show "Session expired" and send the
 * player to the login page: authStore.init() refreshed outside the single-flight
 * coordinator while the page's own requests went out with the expired token, got 401 and
 * refreshed again. The server rotates the refresh family on every refresh, so the second
 * attempt (old cookie) is refused and the session is dropped.
 *
 * The real CORE files (services/api.js, store/authStore.js) are loaded; only the network
 * is faked: an axios adapter that rotates on refresh exactly like the server.
 */
import { test, mock, beforeEach } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// CORE's web services import their siblings without a file extension (the Vite bundler
// resolves them); Node needs the extension, so resolve those specifiers here.
const SIBLING = {
  '../store/toastStore': '../store/toastStore.js',
  './refreshCoordinator': './refreshCoordinator.js',
  '../services/refreshCoordinator': '../services/refreshCoordinator.js',
  './api': './api.js',
  '../services/api': '../services/api.js',
  '../services/socket': '../services/socket.js',
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromServices = context.parentURL?.includes('/client/src/services/');
    const fromStore = context.parentURL?.includes('/client/src/store/');
    if (SIBLING[specifier] && (fromServices || fromStore)) return nextResolve(SIBLING[specifier], context);
    if (specifier === '../i18n' && fromServices) return nextResolve('../i18n/index.js', context);
    return nextResolve(specifier, context);
  },
});

// UI-only dependencies of the loaded services.
const toast = { add() {} };
mock.module(new URL('../store/toastStore.js', import.meta.url).href, {
  namedExports: { useToastStore: { getState: () => toast } },
});
mock.module(new URL('../i18n/index.js', import.meta.url).href, {
  namedExports: { createI18nCore: () => ({ t: (key) => key }), dictionaries: {}, DEFAULT_LOCALE: 'tr' },
});

// Browser globals the services touch (no redirect away from /login in the tests).
globalThis.localStorage = {
  store: new Map(),
  getItem(key) { return this.store.has(key) ? this.store.get(key) : null; },
  setItem(key, value) { this.store.set(key, String(value)); },
  removeItem(key) { this.store.delete(key); },
  clear() { this.store.clear(); },
};
globalThis.window = { location: { pathname: '/', href: '/' } };

// The root socket only has to exist; authStore.init() connects it.
mock.module(new URL('../services/socket.js', import.meta.url).href, {
  namedExports: { socket: { connected: true, connect() {}, emit() {} } },
});

const { default: api } = await import('../services/api.js');
const { useAuthStore } = await import('../store/authStore.js');
const { coordinatedRefresh, refreshInFlight, _reset } = await import('../services/refreshCoordinator.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A server that rotates the refresh family on every refresh; stale cookies are refused. */
function fakeServer() {
  const srv = { version: 20, cookie: 'family-20', refreshes: 0, revoked: 0 };
  srv.adapter = async (config) => {
    const reply = (status, data) => {
      const res = { status, data, headers: {}, config, statusText: String(status) };
      if (status >= 400) throw Object.assign(new Error(`Request failed with status code ${status}`), { config, response: res });
      return res;
    };
    if (config.url.includes('/auth/refresh')) {
      srv.refreshes += 1;
      const sent = srv.cookie; // the cookie the browser attached to this request
      await sleep(20);
      if (sent !== `family-${srv.version}`) {
        srv.revoked += 1;
        return reply(401, { error: { code: 'TOKEN_REVOKED' } });
      }
      srv.version += 1;
      srv.cookie = `family-${srv.version}`; // Set-Cookie on the response
      return reply(200, { accessToken: `t${srv.version}`, user: { _id: 'u1', role: 'user' } });
    }
    await sleep(5);
    if (config.headers?.Authorization !== `Bearer t${srv.version}`) return reply(401, { error: { code: 'TOKEN_EXPIRED' } });
    return reply(200, { ok: true });
  };
  return srv;
}

let savedAdapter;
beforeEach(() => {
  _reset();
  savedAdapter = api.defaults.adapter;
  localStorage.clear();
});
const withServer = (srv, fn) => {
  api.defaults.adapter = srv.adapter;
  return fn().finally(() => { api.defaults.adapter = savedAdapter; });
};

test('page load with an expired access token keeps the session: one refresh for startup and the page request', () => {
  const srv = fakeServer();
  return withServer(srv, async () => {
    localStorage.setItem('accessToken', 't19'); // expired: the server is at version 20
    const startedAt = Date.now();
    const [, page] = await Promise.all([
      useAuthStore.getState().init(), // authStore.init() on mount
      api.get('/users/me'), // a page request racing it with the expired token
    ]);
    assert.ok(Date.now() - startedAt >= 25, 'the request waited for the refresh (20 ms) and then went out');
    assert.equal(page.data.ok, true, 'the page request must not get a 401');
    assert.equal(useAuthStore.getState().user._id, 'u1', 'the session survives the reload');
    assert.equal(srv.refreshes, 1, 'one refresh for the load and the request');
    assert.equal(srv.revoked, 0, 'the refresh family must not be revoked');
    assert.equal(localStorage.getItem('accessToken'), 't21');
  });
});

test('concurrent callers share one in-flight refresh', () => {
  const srv = fakeServer();
  return withServer(srv, async () => {
    localStorage.setItem('accessToken', 't20');
    const first = coordinatedRefresh(() => api.post('/auth/refresh'));
    assert.equal(refreshInFlight(), first, 'the in-flight refresh is visible to callers');
    const second = coordinatedRefresh(() => api.post('/auth/refresh'));
    assert.equal(second, first, 'the second caller joins the refresh already in flight');
    await Promise.all([first, second]);
    assert.equal(srv.refreshes, 1, 'one rotation for both callers');
    assert.equal(refreshInFlight(), null);
  });
});

test('the 401 handler, the chat socket and page load all refresh through the one coordinator', () => {
  // Same entry point in all three: a caller that already finds a refresh in flight gets
  // that promise instead of starting a second rotation.
  const refreshFn = async () => 't21';
  const first = coordinatedRefresh(refreshFn);
  assert.equal(coordinatedRefresh(refreshFn), first, 'a caller finding a refresh in flight joins it');
  const apiSource = readFileSync(new URL('../services/api.js', import.meta.url), 'utf8');
  const chatSource = readFileSync(new URL('../services/chatSocket.js', import.meta.url), 'utf8');
  const storeSource = readFileSync(new URL('../store/authStore.js', import.meta.url), 'utf8');
  assert.match(apiSource, /await coordinatedRefresh\(\s*\(\) => axios\.post\('\/api\/auth\/refresh'/);
  assert.match(apiSource, /refreshInFlight\(\)/);
  assert.match(chatSource, /coordinatedRefresh\(\(\) => api\.post\('\/auth\/refresh'\)\)/);
  assert.match(storeSource, /coordinatedRefresh\(\(\) => api\.post\('\/auth\/refresh'\)\)/);
});

test('without a refresh in flight a request goes out immediately with the stored token', () => {
  const srv = fakeServer();
  return withServer(srv, async () => {
    localStorage.setItem('accessToken', 't20');
    assert.equal(refreshInFlight(), null);
    const page = await api.get('/users/me');
    assert.equal(page.data.ok, true);
    assert.equal(srv.refreshes, 0);
  });
});