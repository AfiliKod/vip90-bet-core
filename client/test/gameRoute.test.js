// Direct `/games/<slug>` visits and in-house links, rendered for a custodial and a non-custodial tenant
// (components/games/InhouseGameRoute.jsx, hooks/useGameHref.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { transformWithOxc } from 'vite';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { MemoryRouter, Routes, Route, Link, useLocation } from 'react-router-dom';

const routeUrl = new URL('../src/components/games/InhouseGameRoute.jsx', import.meta.url);
const { code: routeCode } = await transformWithOxc(readFileSync(routeUrl, 'utf8'), routeUrl.pathname, { jsx: { runtime: 'automatic' } });
const fixtureRegistry = new URL('./fixtures/gameChannelExtensions.js', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('/extensions/index.js') && context.parentURL?.includes('/src/hooks/useGameHref.js')) {
      return { url: fixtureRegistry, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === routeUrl.href) return { format: 'module', source: routeCode, shortCircuit: true };
    if (url.endsWith('/services/api.js')) return {
      format: 'module', source: 'export default { get: async () => { throw new Error("network unavailable"); } };', shortCircuit: true,
    };
    return next(url, context);
  },
});
const { default: InhouseGameRoute } = await import(routeUrl.href);
const { useGameHref } = await import('../src/hooks/useGameHref.js');
const { useModuleStore } = await import('../src/store/moduleStore.js');
const { productModeState } = await import('../src/utils/custodialFeatures.js');

function Where() { const l = useLocation(); return createElement('output', { id: 'where' }, `${l.pathname}${l.search}`); }
function GameLinks() {
  const href = useGameHref();
  return createElement('nav', null, ['/games/crash', '/games/crazywheel', '/igames/vs20'].map(path =>
    createElement(Link, { key: path, to: href(path) }, path)));
}
const app = entry => createElement(MemoryRouter, { initialEntries: [entry] },
  createElement(Where),
  createElement(GameLinks),
  createElement(Routes, null,
    createElement(Route, { path: '/games/crash', element: createElement(InhouseGameRoute, { gameId: 'crash' }, 'CUSTODIAL LAUNCHER') }),
    createElement(Route, { path: '/channel/play/:game', element: 'CHANNEL PLAY' })));

async function withDom(fn) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://operator.example.com' });
  const saved = [globalThis.window, globalThis.document];
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = dom.window.document.getElementById('root');
  const root = createRoot(container);
  const render = async entry => { await act(async () => root.render(app(entry))); return container; };
  try { await fn(render); } finally {
    await act(async () => root.unmount()); dom.window.close();
    [globalThis.window, globalThis.document] = saved;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
}
const hrefs = c => [...c.querySelectorAll('a')].map(a => a.getAttribute('href'));
const where = c => c.querySelector('#where').textContent;

test('custodial tenant: the launcher renders on /games/<slug> and links keep the custodial route', async () => {
  await withDom(async render => {
    await act(async () => useModuleStore.setState({ loaded: true, ...productModeState({ productMode: 'custodial', disabledApiPrefixes: [] }) }));
    const c = await render('/games/crash?ref=home');
    assert.equal(where(c), '/games/crash?ref=home');
    assert.match(c.innerHTML, /CUSTODIAL LAUNCHER/);
    assert.deepEqual(hrefs(c), ['/games/crash', '/games/crazywheel', '/igames/vs20']);
  });
});

test('non-custodial tenant: /games/<slug> is replaced by the play route and links lead there', async () => {
  await withDom(async render => {
    await act(async () => useModuleStore.setState({ loaded: true, ...productModeState({ productMode: 'noncustodial', disabledApiPrefixes: ['/api/inhouse'] }) }));
    const c = await render('/games/crash?ref=home');
    assert.equal(where(c), '/channel/play/crash?ref=home');
    assert.match(c.innerHTML, /CHANNEL PLAY/);
    assert.doesNotMatch(c.innerHTML, /CUSTODIAL LAUNCHER/);
    assert.deepEqual(hrefs(c), ['/channel/play/crash', '/channel/play/wheel', '/igames/vs20']);
  });
});

test('mode not known yet: a direct visit waits instead of mounting the custodial launcher', async () => {
  const realFetch = useModuleStore.getState().fetch;
  await withDom(async render => {
    await act(async () => useModuleStore.setState({ loaded: false, productMode: null, disabledApiPrefixes: [], fetch: () => new Promise(() => {}) }));
    const c = await render('/games/crash');
    assert.equal(where(c), '/games/crash');
    assert.doesNotMatch(c.innerHTML, /CUSTODIAL LAUNCHER/);
    await act(async () => useModuleStore.setState({ loaded: true, ...productModeState({ productMode: 'custodial' }) }));
    assert.match(c.innerHTML, /CUSTODIAL LAUNCHER/);
  });
  useModuleStore.setState({ fetch: realFetch });
});
