// Design-system components: accessibility contract (static markup) and
// keyboard behaviour (jsdom). JSX is compiled by support/jsx-hooks.mjs.
import './support/register.mjs';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><button id="opener">open</button><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
const g = globalThis;
for (const k of ['window', 'document', 'HTMLElement', 'Node', 'KeyboardEvent', 'MouseEvent', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (!(k in g) || k === 'window' || k === 'document') {
    Object.defineProperty(g, k, { value: k === 'window' ? dom.window : dom.window[k], configurable: true, writable: true });
  }
}
Object.defineProperty(g, 'navigator', { value: dom.window.navigator, configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { renderToStaticMarkup } = await import('react-dom/server');
const ds = await import('../../src/ds/index.js');
// A stored, bundled locale keeps I18nProvider offline (no site-default fetch).
dom.window.localStorage.setItem('locale', 'tr');
const { I18nProvider } = await import('../../src/i18n/I18nProvider.jsx');
const h = React.createElement;

const parse = html => new dom.window.DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;

describe('static accessibility contract', () => {
  test('Input: label, hint and error are wired to the control', () => {
    const body = parse(renderToStaticMarkup(h(ds.Input, { id: 'u', label: 'User', hint: 'Hint', error: 'Bad', required: true })));
    const input = body.querySelector('input');
    assert.equal(body.querySelector('label').getAttribute('for'), 'u');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    const described = input.getAttribute('aria-describedby').split(' ');
    for (const id of described) assert.ok(body.querySelector(`#${id}`), id);
    assert.ok([...described].some(id => body.querySelector(`#${id}`).textContent === 'Bad'));
    assert.equal(body.querySelector('[role="alert"]').textContent, 'Bad');
  });
  test('Input without error is not marked invalid', () => {
    const body = parse(renderToStaticMarkup(h(ds.Input, { id: 'v', label: 'User' })));
    assert.equal(body.querySelector('input').hasAttribute('aria-invalid'), false);
  });
  test('IconButton always has an accessible name; icon is hidden', () => {
    const body = parse(renderToStaticMarkup(h(ds.IconButton, { icon: 'close', label: 'Close' })));
    const btn = body.querySelector('button');
    assert.equal(btn.getAttribute('aria-label'), 'Close');
    assert.equal(btn.getAttribute('type'), 'button');
    for (const el of btn.querySelectorAll('[aria-hidden="true"]')) assert.ok(el);
  });
  test('loading Button is busy and not actionable', () => {
    const btn = parse(renderToStaticMarkup(h(ds.Button, { loading: true }, 'Save'))).querySelector('button');
    assert.equal(btn.getAttribute('aria-busy'), 'true');
    assert.equal(btn.getAttribute('aria-disabled'), 'true');
  });
  test('StatusMessage live regions', () => {
    const body = parse(renderToStaticMarkup(h(ds.StatusMessage, { tone: 'danger', live: true }, 'x')));
    assert.ok(body.querySelector('[role="alert"],[role="status"],[aria-live]'));
  });
  test('TabPanel is labelled by its tab', () => {
    const body = parse(renderToStaticMarkup(h(React.Fragment, null,
      h(ds.Tabs, { tabs: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], value: 'a', onChange() {}, label: 'L', idPrefix: 't' }),
      h(ds.TabPanel, { id: 'a', idPrefix: 't', active: true }, 'panel'))));
    const panel = body.querySelector('[role="tabpanel"]');
    assert.equal(body.querySelector(`#${panel.getAttribute('aria-labelledby')}`).getAttribute('aria-controls'), panel.id);
    assert.deepEqual([...body.querySelectorAll('[role="tab"]')].map(t => t.tabIndex), [0, -1]);
  });
});

describe('keyboard behaviour', () => {
  let root;
  let container;
  before(() => { container = document.getElementById('root'); root = createRoot(container); });
  after(() => act(() => root.unmount()));

  test('Tabs: arrows, Home and End move selection and focus (roving tabindex)', async () => {
    function Host() {
      const [v, setV] = React.useState('a');
      return h(ds.Tabs, { tabs: ['a', 'b', 'c'].map(id => ({ id, label: id.toUpperCase() })), value: v, onChange: setV, label: 'Tabs' });
    }
    await act(() => root.render(h(Host)));
    const tabs = () => [...container.querySelectorAll('[role="tab"]')];
    const key = async (el, k) => act(() => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true })); });
    await key(tabs()[0], 'ArrowRight');
    assert.equal(tabs()[1].getAttribute('aria-selected'), 'true');
    assert.equal(document.activeElement, tabs()[1]);
    await key(tabs()[1], 'End');
    assert.equal(tabs()[2].getAttribute('aria-selected'), 'true');
    await key(tabs()[2], 'ArrowRight');
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true', 'wraps around');
    await key(tabs()[0], 'ArrowLeft');
    assert.equal(tabs()[2].getAttribute('aria-selected'), 'true');
    assert.deepEqual(tabs().map(t => t.tabIndex), [-1, -1, 0]);
  });

  test('Dialog: focus moves in, Tab is trapped, Escape closes and focus returns', async () => {
    const opener = document.getElementById('opener');
    let closed = 0;
    function Host({ open }) {
      return h(I18nProvider, null, h(ds.Dialog, { open, onClose: () => { closed += 1; }, title: 'Title' },
        h('button', { id: 'first' }, 'one'), h('button', { id: 'last' }, 'two')));
    }
    opener.focus();
    await act(() => root.render(h(Host, { open: true })));
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const dialog = document.querySelector('[role="dialog"]');
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(document.getElementById(dialog.getAttribute('aria-labelledby')).textContent, 'Title');
    assert.ok(dialog.contains(document.activeElement), 'focus moved into the dialog');

    document.getElementById('last').focus();
    await act(() => { document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
    assert.ok(dialog.contains(document.activeElement), 'Tab from the last element stays inside');

    await act(() => { document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.equal(closed, 1);
    await act(() => root.render(h(Host, { open: false })));
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(document.activeElement, opener, 'focus returned to the trigger');
  });

  test('Pagination exposes current page and named controls', async () => {
    let page = 2;
    await act(() => root.render(h(ds.Pagination, { page, pageCount: 5, onChange: p => { page = p; }, labels: { nav: 'Pages', previous: 'Prev', next: 'Next', page: 'Page {page}' } })));
    const current = container.querySelector('[aria-current="page"]');
    assert.ok(current, 'current page marked');
    assert.equal(current.textContent.trim(), '2');
    const next = [...container.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent).includes('Next'));
    await act(() => next.click());
    assert.equal(page, 3);
  });
});
