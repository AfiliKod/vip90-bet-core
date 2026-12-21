import test from 'node:test';
import assert from 'node:assert/strict';
import { LANDING_SECTION_IDS, resolveLandingSections, pickEventsWithOdds } from './landingSections.js';
import { DEFAULT_SECTION_ORDER } from './pageContent.js';
import { HOME_SECTION_IDS } from '../../../../server/src/pages/registry.js';

test('default order mixes sports and casino rows', () => {
  assert.deepEqual(resolveLandingSections(undefined), ['hero', 'liveBets', 'casinoGames', 'sportsBets', 'tournaments', 'inhouseGames']);
});

test('saved admin order is followed and hidden sections stay hidden', () => {
  const hidden = ['liveBets', 'casinoGames', 'tournaments'];
  assert.deepEqual(resolveLandingSections(['inhouseGames', 'hero', 'sportsBets'], {}, hidden), ['inhouseGames', 'hero', 'sportsBets']);
});

test('a save older than tournaments gets the row right after featured matches', () => {
  assert.deepEqual(
    resolveLandingSections(['hero', 'liveBets', 'casinoGames', 'sportsBets', 'inhouseGames']),
    ['hero', 'liveBets', 'casinoGames', 'sportsBets', 'tournaments', 'inhouseGames'],
  );
});

test('tournaments hidden by the admin stays hidden', () => {
  assert.deepEqual(
    resolveLandingSections(['hero', 'sportsBets', 'inhouseGames'], {}, ['liveBets', 'casinoGames', 'tournaments']),
    ['hero', 'sportsBets', 'inhouseGames'],
  );
});

test('tournaments do not depend on the betting or casino module', () => {
  assert.ok(resolveLandingSections(undefined, { betting: false, casino: false }).includes('tournaments'));
});

test('legacy ids in a saved order are ignored on the landing page', () => {
  // A save older than tournaments still gets that row (see the next tests).
  assert.deepEqual(resolveLandingSections(['quickNav', 'liveBets', 'features'], {}, DEFAULT_SECTION_ORDER.filter(id => !['quickNav', 'liveBets', 'features'].includes(id))), ['liveBets']);
});

test('betting module off drops both sports rows', () => {
  assert.deepEqual(resolveLandingSections(undefined, { betting: false }), ['hero', 'casinoGames', 'tournaments', 'inhouseGames']);
});

test('casino-content module off drops provider game rows but keeps our own games', () => {
  assert.deepEqual(resolveLandingSections(undefined, { casino: false }), ['hero', 'liveBets', 'sportsBets', 'tournaments', 'inhouseGames']);
});

test('unknown module state counts as available', () => {
  assert.deepEqual(resolveLandingSections(undefined, { betting: undefined }), resolveLandingSections(undefined));
});

test('every landing and client section id is accepted by the server validator', () => {
  for (const id of [...LANDING_SECTION_IDS, ...DEFAULT_SECTION_ORDER]) assert.ok(HOME_SECTION_IDS.includes(id), id);
});

test('pickEventsWithOdds keeps order, skips events without odds, caps the count', () => {
  const evs = [{ id: 1, ok: true }, { id: 2, ok: false }, { id: 3, ok: true }, { id: 4, ok: true }];
  assert.deepEqual(pickEventsWithOdds(evs, e => e.ok, 2).map(e => e.id), [1, 3]);
  assert.deepEqual(pickEventsWithOdds(undefined, () => true), []);
  assert.deepEqual(pickEventsWithOdds([null, { id: 5, ok: true }], e => e.ok).map(e => e.id), [5]);
});
