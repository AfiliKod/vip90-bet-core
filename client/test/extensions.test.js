import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClientExtensionRegistry } from '../src/extensions/registry.js';
import { isFeatureDisabled, productModeState, registerCustodialFeatures } from '../src/utils/custodialFeatures.js';
import { ADMIN_NAV_GROUPS, filterNavGroups, hiddenByProductMode } from '../src/components/admin/adminNav.config.js';

// Use Vite's own JSX transform while keeping browser-only dependencies out of node:test.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { transformWithOxc } from 'vite';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { MemoryRouter } from 'react-router-dom';
const gateUrl = new URL('../src/components/admin/CustodialGate.jsx', import.meta.url);
const { code: gateCode } = await transformWithOxc(readFileSync(gateUrl, 'utf8'), gateUrl.pathname, { jsx: { runtime: 'automatic' } });
registerHooks({ load(url, context, next) {
  if (url === gateUrl.href) return { format: 'module', source: gateCode, shortCircuit: true };
  if (url.endsWith('/i18n/I18nProvider.jsx')) return {
    format: 'module', source: 'export const I18nProvider = ({ children }) => children; export const useTranslation = () => ({ t: key => key });', shortCircuit: true,
  };
  if (url.endsWith('/services/api.js')) return {
    format: 'module', source: 'export default { get: async () => { throw new Error("network unavailable"); } };', shortCircuit: true,
  };
  return next(url, context);
} });
const { CustodialOnly, CustodialRoute } = await import(gateUrl.href);
const { useModuleStore } = await import('../src/store/moduleStore.js');
const { registerDictionary, dictionaries, loadLocale } = await import('../src/i18n/index.js');

test('unknown, pending, error and custodial product modes fail open even with stray prefixes', () => {
  for (const data of [null, {}, { productMode: 'unknown', disabledApiPrefixes: ['/api/igames'] },
    { productMode: 'custodial', disabledApiPrefixes: ['/api/igames'] }]) {
    const state = productModeState(data);
    assert.equal(isFeatureDisabled('igames', state.disabledApiPrefixes), false);
    assert.equal(filterNavGroups(ADMIN_NAV_GROUPS, item => isFeatureDisabled(item.custodialFeature, state.disabledApiPrefixes)), ADMIN_NAV_GROUPS);
  }
});

test('known noncustodial response hides only features under disabled prefixes and drops empty nav groups', () => {
  const state = productModeState({ productMode: 'noncustodial', disabledApiPrefixes: ['/api/admin/igames', '/api/bank', null] });
  assert.equal(isFeatureDisabled('igames', state.disabledApiPrefixes), true);
  assert.equal(isFeatureDisabled('wallet', state.disabledApiPrefixes), true);
  assert.equal(isFeatureDisabled('cryptoPayment', state.disabledApiPrefixes), false);
  assert.equal(isFeatureDisabled('unknown', state.disabledApiPrefixes), false);
  assert.equal(isFeatureDisabled(['/api/banking'], state.disabledApiPrefixes), false);
  assert.equal(isFeatureDisabled(['/api/bank/requests'], state.disabledApiPrefixes), true);
  const groups = filterNavGroups(ADMIN_NAV_GROUPS, item => isFeatureDisabled(item.custodialFeature, state.disabledApiPrefixes));
  assert.equal(groups.some(g => g.id === 'finance'), false);
  assert.equal(groups.flatMap(g => g.items).some(i => i.id === 'igames'), false);
  assert.equal(groups.flatMap(g => g.items).some(i => i.id === 'users'), true);
});

test('hiddenByProductMode: custodial features hide in noncustodial mode, nonCustodialOnly items show only there', () => {
  const modeOf = (data) => {
    const state = productModeState(data);
    return { productMode: state.productMode, isDisabled: (f) => isFeatureDisabled(f, state.disabledApiPrefixes) };
  };
  const ids = (mode) => filterNavGroups(ADMIN_NAV_GROUPS, item => hiddenByProductMode(item, mode)).flatMap(g => g.items).map(i => i.id);
  for (const data of [null, { productMode: 'custodial', disabledApiPrefixes: [] }]) {
    assert.equal(ids(modeOf(data)).includes('reward-payouts'), false, 'custodial / unknown: no reward payouts entry');
    assert.equal(ids(modeOf(data)).includes('wallet'), true);
  }
  const nc = ids(modeOf({ productMode: 'noncustodial', disabledApiPrefixes: ['/api/bank', '/api/crypto', '/api/slikair'] }));
  assert.equal(nc.includes('reward-payouts'), true);
  assert.equal(nc.includes('wallet'), false);
});

test('empty client registry preserves the app, CORE routes, chrome and navigation', () => {
  const r = createClientExtensionRegistry();
  const app = { name: 'App' };
  assert.equal(r.wrapApp(app), app);
  assert.deepEqual(r.routeGroups(), []);
  assert.deepEqual(r.keys(), []);
  assert.equal(r.hideSiteChrome('/'), false);
  assert.equal(r.isNavVisible({}, { productMode: null }), true);
});

test('client manifests contribute providers in outermost-first order, own routes, predicates and feature prefixes', () => {
  const r = createClientExtensionRegistry({ registerFeatures: registerCustodialFeatures });
  r.register({ key: 'fixture', providers: [child => `outer(${child})`, child => `inner(${child})`],
    routeGroups: [{ path: '/fixture/*', element: 'page', hideSiteChrome: true }],
    navPredicates: [(item, mode) => item.id !== 'fixture-only' || mode.nonCustodial],
    custodialFeatures: { fixtureFeature: ['/api/fixture-money'] } });
  assert.equal(r.wrapApp('App'), 'outer(inner(App))');
  assert.equal(r.routeGroups()[0].element, 'page');
  assert.equal(r.hideSiteChrome('/fixture'), true);
  assert.equal(r.hideSiteChrome('/fixture/game'), true);
  assert.equal(r.hideSiteChrome('/fixtures'), false);
  assert.equal(r.hideSiteChrome('/'), false);
  assert.equal(r.isNavVisible({ id: 'fixture-only' }, { nonCustodial: false }), false);
  assert.equal(r.isNavVisible({ id: 'fixture-only' }, { nonCustodial: true }), true);
  assert.equal(isFeatureDisabled('fixtureFeature', ['/api/fixture-money']), true);
  assert.throws(() => r.register({ key: 'fixture' }), /Duplicate/);
  assert.throws(() => r.register({ key: 'root', routeGroups: [{ path: '/', element: 'override' }] }), /own absolute prefix/);
});

test('dictionary contributions merge before and after lazy locale loads, preserving CORE keys and fallback', async () => {
  const r = createClientExtensionRegistry({ registerDictionary });
  const original = dictionaries.tr['auth.username'];
  r.register({ key: 'dictionary-fixture', dictionaries: {
    tr: { 'fixture.greeting': 'Merhaba' }, en: { 'fixture.greeting': 'Hello' },
  } });
  assert.equal(dictionaries.tr['fixture.greeting'], 'Merhaba');
  assert.equal(dictionaries.tr['auth.username'], original);
  assert.equal(dictionaries.en, undefined, 'registration must not mark an unloaded CORE locale as loaded');
  assert.equal(await loadLocale('en'), 'en');
  assert.equal(dictionaries.en['fixture.greeting'], 'Hello');
  assert.equal(dictionaries.en['auth.username'], 'Username');
  registerDictionary('en', { 'fixture.later': 'Later' });
  assert.equal(dictionaries.en['fixture.later'], 'Later');
  assert.throws(() => registerDictionary('xx', {}), /Invalid extension dictionary/);
  assert.throws(() => registerDictionary('tr', { bad: 'value' }));
});


test('rendered gates show until mode is known and replace/hide children only when disabled', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://operator.example.com' });
  const savedWindow = globalThis.window, savedDocument = globalThis.document;
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = dom.window.document.getElementById('root');
  const root = createRoot(container);
  const render = async Component => {
    await act(async () => root.render(createElement(MemoryRouter, null,
      createElement(Component, { feature: 'igames' }, 'FIXTURE PAGE'))));
    return container.innerHTML;
  };
  try {
    for (const data of [null, { productMode: 'custodial' }]) {
      await act(async () => useModuleStore.setState({ loaded: true, ...productModeState(data) }));
      assert.match(await render(CustodialOnly), /FIXTURE PAGE/);
      assert.match(await render(CustodialRoute), /FIXTURE PAGE/);
    }
    await act(async () => useModuleStore.getState().fetch()); // simulated network error: still open
    assert.match(await render(CustodialRoute), /FIXTURE PAGE/);
    await act(async () => useModuleStore.setState({ loaded: true, ...productModeState({ productMode: 'noncustodial', disabledApiPrefixes: ['/api/igames'] }) }));
    assert.equal(await render(CustodialOnly), '');
    const disabled = await render(CustodialRoute);
    assert.doesNotMatch(disabled, /FIXTURE PAGE/);
    assert.match(disabled, /custodial-unavailable/);
  } finally {
    await act(async () => root.unmount()); dom.window.close();
    globalThis.window = savedWindow; globalThis.document = savedDocument;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
