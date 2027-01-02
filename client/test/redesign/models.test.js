// Unit tests for the redesign's pure modules (no DOM, no network).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeApiError, errorMessageKey } from '../../src/features/apiErrors.js';
import { clientDemoDefault, shouldShowDemoBanner } from '../../src/features/demoEnvironmentModel.js';
import { safeRedirect, validateUsername, validateEmail, failedFields } from '../../src/features/account/authModel.js';
import { validateNewPassword, ACCOUNT_TABS } from '../../src/features/account/accountModel.js';
import { txDirection, txTypeKey, txStatusTone, txAbsAmount } from '../../src/features/account/txFormat.js';
import { buildNav, isNavActive, isPlayerPath } from '../../src/shell/navModel.js';
import { paginationRange } from '../../src/ds/pagination.js';

const httpErr = (status, body) => ({ response: { status, data: body } });

describe('normalizeApiError', () => {
  test('cancellation is its own kind', () => {
    assert.equal(normalizeApiError({ name: 'AbortError' }).kind, 'cancelled');
    assert.equal(normalizeApiError({ code: 'ERR_CANCELED' }).kind, 'cancelled');
  });
  test('network failure without response', () => {
    assert.equal(normalizeApiError({ request: {}, message: 'x' }).kind, 'network');
  });
  test('missing add-on (503) and homologation lock (403) both read as module unavailable', () => {
    assert.equal(normalizeApiError(httpErr(503, { error: { code: 'MODULE_NOT_INSTALLED' } })).kind, 'moduleUnavailable');
    assert.equal(normalizeApiError(httpErr(503, { error: { code: 'MODULE_DISABLED' } })).kind, 'moduleUnavailable');
    assert.equal(normalizeApiError(httpErr(403, { error: { code: 'PAYMENTS_LOCKED_HOMOLOGATION' } })).kind, 'moduleUnavailable');
    assert.equal(normalizeApiError(httpErr(403, { error: { code: 'FORBIDDEN' } })).kind, 'forbidden');
  });
  test('status mapping', () => {
    assert.equal(normalizeApiError(httpErr(401, {})).kind, 'unauthorized');
    assert.equal(normalizeApiError(httpErr(404, {})).kind, 'notFound');
    assert.equal(normalizeApiError(httpErr(429, {})).kind, 'rateLimited');
    assert.equal(normalizeApiError(httpErr(400, {})).kind, 'validation');
    assert.equal(normalizeApiError(httpErr(500, {})).kind, 'server');
    assert.equal(normalizeApiError(null).kind, 'unknown');
  });
  test('never forwards server text, only safe machine codes', () => {
    const n = normalizeApiError(httpErr(500, { error: { code: '<script>alert(1)</script>', message: 'stack at /srv/x.js' } }));
    assert.equal(n.code, null);
    assert.equal(Object.keys(n).sort().join(), 'code,kind,status');
    assert.equal(normalizeApiError(httpErr(400, { error: 'VALIDATION_ERROR' })).code, 'VALIDATION_ERROR');
  });
  test('message key', () => {
    assert.equal(errorMessageKey({ kind: 'network' }), 'ux.error.network');
    assert.equal(errorMessageKey(undefined), 'ux.error.unknown');
  });
});

describe('demo banner (fail-safe)', () => {
  test('client default is on unless explicitly false', () => {
    assert.equal(clientDemoDefault({}), true);
    assert.equal(clientDemoDefault({ VITE_DEMO_MODE: 'FALSE' }), false);
    assert.equal(clientDemoDefault({ VITE_DEMO_MODE: 'true' }), true);
  });
  test('shown while the server state is unknown', () => {
    assert.equal(shouldShowDemoBanner({ server: null, clientDefault: false }), true);
  });
  test('server homologation forces it even if the client build turned it off', () => {
    assert.equal(shouldShowDemoBanner({ server: { homologation: true, paymentsLocked: true }, clientDefault: false }), true);
    assert.equal(shouldShowDemoBanner({ server: { homologation: false, paymentsLocked: false }, clientDefault: false }), false);
  });
});

describe('auth model', () => {
  test('safeRedirect blocks open redirects', () => {
    assert.equal(safeRedirect('/account'), '/account');
    for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', 'javascript:alert(1)', '', null, 42]) {
      assert.equal(safeRedirect(bad), '/', String(bad));
    }
  });
  test('username mirrors registerSchema', () => {
    assert.equal(validateUsername('ab'), 'authx.rule.usernameLength');
    assert.equal(validateUsername('a'.repeat(31)), 'authx.rule.usernameLength');
    assert.equal(validateUsername('bad name'), 'authx.rule.usernameChars');
    assert.equal(validateUsername('good_name1'), null);
  });
  test('email', () => {
    assert.equal(validateEmail('name@example.test'), null);
    assert.equal(validateEmail('nope'), 'authx.rule.email');
    assert.equal(validateEmail(`${'a'.repeat(95)}@x.test`), 'authx.rule.email');
  });
  test('failedFields reads zod flatten details only', () => {
    assert.deepEqual(failedFields({ error: { details: { fieldErrors: { username: ['x'], email: [] } } } }), ['username']);
    assert.deepEqual(failedFields({}), []);
    assert.deepEqual(failedFields(undefined), []);
  });
  test('password rule mirrors the server', () => {
    assert.equal(validateNewPassword('Short1'), 'account.security.rule.length');
    assert.equal(validateNewPassword('alllower1'), 'account.security.rule.upper');
    assert.equal(validateNewPassword('NoDigitsHere'), 'account.security.rule.digit');
    assert.equal(validateNewPassword('Valid1234'), null);
    assert.equal(validateNewPassword(`A1${'x'.repeat(127)}`), 'account.security.rule.length');
    assert.ok(ACCOUNT_TABS.includes('wallet'));
  });
});

describe('transaction formatting is presentational', () => {
  test('direction by type, then by sign', () => {
    assert.equal(txDirection({ type: 'deposit', amount: 5 }), 'credit');
    assert.equal(txDirection({ type: 'bet', amount: 5 }), 'debit');
    assert.equal(txDirection({ type: 'admin_adjustment', amount: -3 }), 'debit');
    assert.equal(txDirection({ type: 'admin_adjustment', amount: 3 }), 'credit');
    assert.equal(txDirection({ type: 'mystery', amount: 0 }), 'neutral');
  });
  test('labels and tones', () => {
    assert.equal(txTypeKey('admin_adjustment'), 'account.tx.type.adminAdjustment');
    assert.equal(txTypeKey('anything_else'), 'account.tx.type.other');
    assert.equal(txStatusTone('completed'), 'success');
    assert.equal(txStatusTone('rejected'), 'danger');
    assert.equal(txStatusTone('pending'), 'warning');
    assert.equal(txAbsAmount({ amount: -12.5 }), 12.5);
    assert.equal(txAbsAmount({ amount: 'x' }), 0);
  });
});

describe('navigation model', () => {
  const ids = nav => nav.flatMap(s => s.items.map(i => i.id));
  test('guest sees no account section and no admin link', () => {
    const v = ids(buildNav({ user: null, modules: {} }));
    assert.ok(!v.includes('account') && !v.includes('admin') && v.includes('catalog'));
  });
  test('admin link only for admins (server still enforces)', () => {
    assert.ok(ids(buildNav({ user: { role: 'admin' } })).includes('admin'));
    assert.ok(!ids(buildNav({ user: { role: 'user' } })).includes('admin'));
  });
  test('unavailable modules are labelled, not hidden', () => {
    const items = buildNav({ user: null, modules: { betting: false, 'casino-content': true } }).flatMap(s => s.items);
    assert.equal(items.find(i => i.id === 'sports').unavailable, true);
    assert.equal(items.find(i => i.id === 'casino').unavailable, false);
  });
  test('no incentive features in the navigation', () => {
    const all = ids(buildNav({ user: { role: 'admin' } }));
    for (const x of ['promotions', 'tournaments', 'bonus', 'vip']) assert.ok(!all.includes(x), x);
  });
  test('active state', () => {
    const [explore, account] = buildNav({ user: { role: 'user' } });
    const home = explore.items[0]; const catalog = explore.items[1];
    const acc = account.items[0]; const wallet = account.items[1];
    assert.equal(isNavActive(home, { pathname: '/catalog' }), false);
    assert.equal(isNavActive(catalog, { pathname: '/catalog/dice' }), true);
    assert.equal(isNavActive(catalog, { pathname: '/catalogue' }), false);
    assert.equal(isNavActive(wallet, { pathname: '/account', search: '?tab=wallet' }), true);
    assert.equal(isNavActive(acc, { pathname: '/account', search: '?tab=wallet' }), false);
    assert.equal(isNavActive(acc, { pathname: '/account', search: '?tab=security' }), true);
    assert.equal(isPlayerPath('/admin/users'), false);
    assert.equal(isPlayerPath('/'), true);
  });
});

describe('paginationRange', () => {
  test('short ranges are complete', () => assert.deepEqual(paginationRange(1, 3), [1, 2, 3]));
  test('long ranges are elided and never exceed seven slots', () => {
    assert.deepEqual(paginationRange(1, 12), [1, 2, 3, 4, 5, '…', 12]);
    assert.deepEqual(paginationRange(6, 12), [1, '…', 5, 6, 7, '…', 12]);
    assert.deepEqual(paginationRange(12, 12), [1, '…', 8, 9, 10, 11, 12]);
    for (let p = 1; p <= 30; p++) assert.ok(paginationRange(p, 30).length <= 7);
  });
});
