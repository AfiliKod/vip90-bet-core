import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';

// The 18+ confirmation on game launches (services/ageGate.js): the interceptor on its own, then the real
// platform API client (services/api.js) with the real AgeGateHost/AgeGateScreen, the network replaced by an
// axios adapter.

const srcUrl = new URL('../src/', import.meta.url);
const JSX_FILES = ['components/games/AgeGateHost.jsx', 'components/games/AgeGateScreen.jsx'].map((p) => new URL(p, srcUrl).href);
const jsxCode = new Map();
for (const href of JSX_FILES) {
  const path = fileURLToPath(href);
  const { code } = await transformWithOxc(readFileSync(path, 'utf8'), path, { jsx: { runtime: 'automatic' } });
  jsxCode.set(href, code);
}
registerHooks({
  // Vite resolves extensionless relative imports; node does not.
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(srcUrl.href) && !/\.[cm]?jsx?$/.test(specifier)) {
      for (const ext of ['.js', '.jsx', '/index.js']) {
        const candidate = new URL(specifier + ext, context.parentURL);
        if (existsSync(fileURLToPath(candidate))) return next(candidate.href, context);
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (jsxCode.has(url)) return { format: 'module', source: jsxCode.get(url), shortCircuit: true };
    if (url.endsWith('/i18n/I18nProvider.jsx')) return {
      format: 'module', shortCircuit: true,
      source: 'export const I18nProvider = ({ children }) => children; export const useTranslation = () => ({ t: (key) => key, locale: "tr" });',
    };
    return next(url, context);
  },
});

const dom = new JSDOM('<div id="root"></div>', { url: 'https://operator.example.com/games/dice' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { AxiosError } = await import('axios');
const { createAgeGateInterceptor, isAgeConfirmationRequired, requestAgeConfirmation, useAgeGateStore } =
  await import(new URL('services/ageGate.js', srcUrl).href);
const { default: api } = await import(new URL('services/api.js', srcUrl).href);
const { default: AgeGateHost } = await import(JSX_FILES[0]);

const ageRefusal = (config = {}) => Object.assign(new Error('403'), {
  config, response: { status: 403, data: { error: { code: 'AGE_CONFIRMATION_REQUIRED', message: 'confirm 18+' } } },
});

test('isAgeConfirmationRequired matches only the server 403 shape (and a bare legacy code)', () => {
  assert.equal(isAgeConfirmationRequired(ageRefusal()), true);
  assert.equal(isAgeConfirmationRequired({ response: { status: 403, data: { code: 'AGE_CONFIRMATION_REQUIRED' } } }), true);
  assert.equal(isAgeConfirmationRequired({ response: { status: 403, data: { error: { code: 'FORBIDDEN' } } } }), false);
  assert.equal(isAgeConfirmationRequired({ response: { status: 401, data: { error: { code: 'AGE_CONFIRMATION_REQUIRED' } } } }), false);
  assert.equal(isAgeConfirmationRequired(new Error('network')), false);
});

test('interceptor: confirm → one retry; dismissed → original error; retried refusal is not asked again', async () => {
  let asked = 0;
  let retried = 0;
  let answer = true;
  const onRejected = createAgeGateInterceptor({
    request: async () => { asked += 1; return answer; },
    retry: async (config) => { retried += 1; if (config.refuseAgain) throw ageRefusal(config); return { data: 'ok' }; },
  });

  assert.deepEqual(await onRejected(ageRefusal({ url: '/inhouse-provider/launch' })), { data: 'ok' });
  assert.equal(asked, 1);
  assert.equal(retried, 1);

  answer = false;
  const dismissed = ageRefusal({ url: '/nc/games/launch' });
  await assert.rejects(onRejected(dismissed), (e) => e === dismissed);
  assert.equal(retried, 1, 'a dismissed prompt retries nothing');

  answer = true;
  const config = { url: '/igames/game/launch', refuseAgain: true };
  const again = await onRejected(ageRefusal(config)).catch((e) => e);
  // The retry's own refusal goes back through the chain: it is passed on, not asked about.
  await assert.rejects(onRejected(again), (e) => e === again);
  assert.equal(asked, 3);
  assert.equal(retried, 2);

  const other = Object.assign(new Error('403'), { config: {}, response: { status: 403, data: { error: { code: 'GEO_BLOCKED' } } } });
  await assert.rejects(onRejected(other), (e) => e === other);
  const optedOut = ageRefusal({ ageGate: false });
  await assert.rejects(onRejected(optedOut), (e) => e === optedOut);
  assert.equal(asked, 3);
});

test('concurrent refusals share one prompt', async () => {
  const a = requestAgeConfirmation({ gameName: 'dice' });
  const b = requestAgeConfirmation({ gameName: 'crash' });
  assert.equal(a, b);
  assert.equal(useAgeGateStore.getState().request.gameName, 'dice');
  useAgeGateStore.getState().settle(true);
  assert.equal(await a, true);
  assert.equal(useAgeGateStore.getState().request, null);
});

// ── Through the real API client and screen ───────────────────────────────────────────────────────────
function respond(config, status, data) {
  const response = { data, status, statusText: String(status), headers: {}, config, request: {} };
  if (status >= 400) throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
  return response;
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const click = (el) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
const button = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label);

async function withHost(adapter, run) {
  const savedAdapter = api.defaults.adapter;
  api.defaults.adapter = adapter;
  const root = createRoot(document.getElementById('root'));
  await act(async () => root.render(createElement(AgeGateHost)));
  try {
    await run();
  } finally {
    useAgeGateStore.getState().settle(false);
    await act(async () => root.unmount());
    api.defaults.adapter = savedAdapter;
  }
}

test('launch 403 → confirmation screen → confirm posts age-confirm → the launch is retried once', async () => {
  const calls = [];
  let confirmed = false;
  await withHost(async (config) => {
    calls.push(`${config.method} ${config.url}`);
    if (config.url === '/auth/age-confirm') {
      assert.deepEqual(JSON.parse(config.data), { confirmed: true });
      confirmed = true;
      return respond(config, 200, { ageConsent: true });
    }
    if (!confirmed) return respond(config, 403, { error: { code: 'AGE_CONFIRMATION_REQUIRED', message: 'confirm 18+' } });
    return respond(config, 200, { url: 'https://games.example.test/play/dice?token=x' });
  }, async () => {
    const launch = api.post('/inhouse-provider/launch', { gameId: 'dice' });
    await flush();
    assert.ok(button('ageGate.confirm'), 'the confirmation screen is shown');
    assert.equal(document.querySelector('[role="dialog"]') !== null, true);

    await click(button('ageGate.confirm'));
    const { data } = await launch;
    assert.equal(data.url, 'https://games.example.test/play/dice?token=x');
    assert.deepEqual(calls, ['post /inhouse-provider/launch', 'post /auth/age-confirm', 'post /inhouse-provider/launch']);
    await flush();
    assert.equal(button('ageGate.confirm'), undefined, 'the screen is gone after the confirmation');
  });
});

test('a 422 refusal of the confirmation shows its message and does not retry the launch', async () => {
  const calls = [];
  await withHost(async (config) => {
    calls.push(config.url);
    if (config.url === '/auth/age-confirm') {
      return respond(config, 422, { error: { code: 'AGE_NOT_ELIGIBLE', message: 'too young' } });
    }
    return respond(config, 403, { error: { code: 'AGE_CONFIRMATION_REQUIRED' } });
  }, async () => {
    const launch = api.post('/igames/game/launch', { game: 'x' });
    const outcome = launch.then(() => 'resolved', (e) => e);
    await flush();
    await click(button('ageGate.confirm'));
    await flush();
    assert.equal(document.querySelector('[role="alert"]')?.textContent, 'ageGate.notEligible');
    assert.ok(button('ageGate.confirm'), 'the screen stays up after a refusal');
    assert.deepEqual(calls, ['/igames/game/launch', '/auth/age-confirm'], 'no retry after a 422');

    await click(button('ageGate.cancel'));
    const err = await outcome;
    assert.equal(isAgeConfirmationRequired(err), true, 'cancelling fails the launch with the original refusal');
    assert.deepEqual(calls, ['/igames/game/launch', '/auth/age-confirm']);
  });
});

test('a second 403 after a recorded confirmation fails the launch instead of looping', async () => {
  const calls = [];
  await withHost(async (config) => {
    calls.push(config.url);
    if (config.url === '/auth/age-confirm') return respond(config, 200, { ageConsent: true });
    return respond(config, 403, { error: { code: 'AGE_CONFIRMATION_REQUIRED' } });
  }, async () => {
    const outcome = api.post('/nc/games/launch', { game: 'crash' }).then(() => 'resolved', (e) => e);
    await flush();
    await click(button('ageGate.confirm'));
    const err = await outcome;
    assert.equal(isAgeConfirmationRequired(err), true);
    await flush();
    assert.equal(button('ageGate.confirm'), undefined, 'not asked a second time');
    assert.deepEqual(calls, ['/nc/games/launch', '/auth/age-confirm', '/nc/games/launch']);
  });
});

test.after(() => {
  dom.window.close();
});
