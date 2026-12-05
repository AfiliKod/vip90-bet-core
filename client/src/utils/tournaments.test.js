import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { countdownTarget, splitDuration, formatCountdown, elapsedPercent, tournamentTitle, medal } from './tournaments.js';

describe('tournament helpers', () => {
  test('countdown runs to the start while upcoming and to the end while running', () => {
    const item = { startsAt: '2026-12-05T10:00:00Z', endsAt: '2026-12-05T12:00:00Z' };
    assert.equal(countdownTarget({ ...item, phase: 'upcoming' }), Date.parse(item.startsAt));
    assert.equal(countdownTarget({ ...item, phase: 'running' }), Date.parse(item.endsAt));
    assert.equal(countdownTarget({ ...item, phase: 'settled' }), null);
  });

  test('formats durations', () => {
    assert.deepEqual(splitDuration(90061000), { d: 1, h: 1, m: 1, s: 1 });
    assert.equal(formatCountdown(90061000, 'g'), '1g 01:01:01');
    assert.equal(formatCountdown(59000), '00:00:59');
    assert.equal(formatCountdown(-5), '00:00:00');
  });

  test('elapsed percent is clamped', () => {
    const item = { startsAt: '2026-12-05T10:00:00Z', endsAt: '2026-12-05T12:00:00Z' };
    assert.equal(elapsedPercent(item, Date.parse('2026-12-05T11:00:00Z')), 50);
    assert.equal(elapsedPercent(item, Date.parse('2026-12-05T13:00:00Z')), 100);
    assert.equal(elapsedPercent(item, Date.parse('2026-12-05T09:00:00Z')), 0);
  });

  test('demo templates are translated, other titles shown as written', () => {
    const t = (k) => (k === 'tournaments.template.dailySlotRace' ? 'Günlük Slot Yarışı' : k);
    assert.equal(tournamentTitle({ title: 'Daily Slot Race', demoTemplate: 'dailySlotRace' }, t), 'Günlük Slot Yarışı');
    assert.equal(tournamentTitle({ title: 'Mine', demoTemplate: 'unknown' }, t), 'Mine');
    assert.equal(tournamentTitle({ title: 'Mine' }, t), 'Mine');
  });

  test('medals for the podium only', () => {
    assert.deepEqual([1, 2, 3, 4, null].map(medal), ['🥇', '🥈', '🥉', null, null]);
  });
});

test('currencyFor reuses the active currency for its code and builds one otherwise', async () => {
  const { currencyFor } = await import('./tournaments.js');
  const active = { code: 'TRY', symbol: '₺', locale: 'tr-TR' };
  assert.equal(currencyFor('TRY', active), active);
  assert.equal(currencyFor(undefined, active), active);
  assert.deepEqual(currencyFor('USD', active), { code: 'USD', symbol: 'USD', locale: 'tr-TR' });
});
