/**
 * The admin game settings form shows the RTP cap ranges the server enforces: every bounded form
 * field converts to the min/max of its GameSettings schema field (services/gameSettings.js refuses
 * writes outside them, RTP_EXCEEDS_CAP on the RTP side). The RTP preview tables are copies of the
 * in-house provider's paytables; with the provider installed they must match it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const source = readFileSync(`${root}client/src/pages/admin/GameSettings.jsx`, 'utf8');
const { default: GameSettings } = await import(`${root}server/src/models/GameSettings.js`);

const FIELD_RE = /\{ key: '([A-Za-z0-9]+)'[^}]*?(?:transform: '([A-Za-z]+)', )?min: ([\d.]+), max: ([\d.]+) \}/g;
const round = (v) => Math.round(v * 1e6) / 1e6;

function storedRange(transform, min, max) {
  if (transform === 'houseEdgeToRtp') return [round(100 - max), round(100 - min)];
  if (transform === 'fractionToPercent') return [round(min / 100), round(max / 100)];
  return [min, max];
}

test('every bounded form field matches its schema bounds', () => {
  const fields = [...source.matchAll(FIELD_RE)];
  assert.ok(fields.length >= 25, `found ${fields.length} bounded fields`);
  for (const [, key, transform, min, max] of fields) {
    const path = GameSettings.schema.path(key);
    assert.ok(path, `${key} is a GameSettings field`);
    const [lo, hi] = storedRange(transform, Number(min), Number(max));
    assert.deepEqual([lo, hi], [path.options.min, path.options.max], key);
  }
});

test('the form names the 99 % cap', () => {
  assert.match(source, /const RTP_CAP_PERCENT = 99;/);
  assert.match(source, /'RTP_EXCEEDS_CAP'/);
});

const providerMath = `${root}server/src/premium/inhouse-provider/math/instantGamesMath.js`;
const providerRules = `${root}server/src/premium/inhouse-provider/engine/games/gameRules.js`;
const installed = existsSync(providerMath) && existsSync(providerRules);

test('the RTP preview tables are the provider\'s paytables', { skip: !installed && 'in-house provider not installed' }, async () => {
  const { PLINKO_MULT } = await import(providerMath);
  const { KENO_PAYOUTS } = await import(providerRules);
  const plinko = source.match(/const PLINKO_MULT = (\{[\s\S]*?\n\});/)[1].replace(/\/\/.*$/gm, '');
  const keno = source.match(/const KENO_PAYOUTS = (\{[\s\S]*?\n\});/)[1];
  const clientPlinko = Function(`return (${plinko});`)();
  const clientKeno = Function(`return (${keno});`)();
  for (const risk of ['low', 'medium', 'high']) assert.deepEqual(clientPlinko[risk][16], PLINKO_MULT[risk][16], `plinko ${risk}`);
  for (const [picks, row] of Object.entries(clientKeno)) assert.deepEqual(row, KENO_PAYOUTS[picks], `keno ${picks}`);
});
