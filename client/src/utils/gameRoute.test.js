import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClientExtensionRegistry } from '../extensions/registry.js';
import { inhouseSlugFromPath, resolveGameHref } from './gameRoute.js';

const custodial = { ready: true, productMode: 'custodial', nonCustodial: false };
const nonCustodial = { ready: true, productMode: 'noncustodial', nonCustodial: true };
const pending = { ready: false, productMode: null, nonCustodial: false };
// Same shape as the NC module's contribution: move entries only on a known non-custodial tenant.
const channelModule = {
  key: 'channel-fixture',
  gameRoute: (slug, mode) => (mode?.ready && mode.nonCustodial ? `/channel/play/${slug === 'crazywheel' ? 'wheel' : slug}` : null),
};

test('inhouseSlugFromPath reads only CORE in-house game paths', () => {
  assert.equal(inhouseSlugFromPath('/games/crash'), 'crash');
  assert.equal(inhouseSlugFromPath('/games/kingofmoney'), 'kingofmoney');
  for (const path of ['/games/', '/games/crash/x', '/igames/crash', '/casino', 'games/crash', null, undefined, 7]) {
    assert.equal(inhouseSlugFromPath(path), null, String(path));
  }
});

test('without a module every tenant keeps /games/<slug> and other links are untouched', () => {
  const r = createClientExtensionRegistry();
  assert.equal(r.hasGameRoutes(), false);
  for (const mode of [custodial, nonCustodial, pending, undefined]) {
    assert.equal(resolveGameHref(r, '/games/crash', mode), '/games/crash');
    assert.equal(resolveGameHref(r, '/igames/vs20?name=x', mode), '/igames/vs20?name=x');
  }
});

test('custodial and not-yet-known tenants keep the custodial route with a channel module installed', () => {
  const r = createClientExtensionRegistry();
  r.register(channelModule);
  assert.equal(r.hasGameRoutes(), true);
  for (const mode of [custodial, pending, undefined]) {
    assert.equal(resolveGameHref(r, '/games/mines', mode), '/games/mines');
    assert.equal(resolveGameHref(r, '/games/crazywheel', mode), '/games/crazywheel');
  }
});

test('a non-custodial tenant reaches the module play route for every in-house entry', () => {
  const r = createClientExtensionRegistry();
  r.register(channelModule);
  assert.equal(resolveGameHref(r, '/games/mines', nonCustodial), '/channel/play/mines');
  assert.equal(resolveGameHref(r, '/games/crazywheel', nonCustodial), '/channel/play/wheel');
  assert.equal(resolveGameHref(r, '/igames/vs20', nonCustodial), '/igames/vs20');
});

test('gameRoute must be a function and may only answer an absolute in-app path', () => {
  const r = createClientExtensionRegistry();
  assert.throws(() => r.register({ key: 'bad', gameRoute: '/x' }), /Invalid gameRoute/);
  r.register({ key: 'offsite', gameRoute: () => '//evil.example/play' });
  r.register({ key: 'relative', gameRoute: () => 'play/crash' });
  assert.equal(r.gamePath('crash', nonCustodial), '/games/crash');
});
