// i18n integrity for the redesign: locale parity, key format, placeholders,
// and every literal t('…') key used by the new UI resolves in en and pt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import en from '../../src/i18n/dictionaries/redesign/en.js';
import pt from '../../src/i18n/dictionaries/redesign/pt.js';
import es from '../../src/i18n/dictionaries/redesign/es.js';
import tr from '../../src/i18n/dictionaries/redesign/tr.js';
import enFull from '../../src/i18n/dictionaries/en.js';
import ptFull from '../../src/i18n/dictionaries/pt.js';

const KEY_RE = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const params = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');

test('the four redesign dictionaries have exactly the same keys', () => {
  const base = Object.keys(en).sort();
  for (const [name, d] of Object.entries({ pt, es, tr })) assert.deepEqual(Object.keys(d).sort(), base, name);
});

test('keys are valid and values are non-empty strings with matching placeholders', () => {
  for (const [k, v] of Object.entries(en)) {
    assert.match(k, KEY_RE, k);
    for (const [name, d] of Object.entries({ en, pt, es, tr })) {
      assert.equal(typeof d[k], 'string', `${name}:${k}`);
      assert.ok(d[k].trim().length > 0, `${name}:${k} empty`);
      assert.equal(params(d[k]), params(v), `${name}:${k} placeholders`);
    }
  }
});

test('the redesign layer does not silently override existing keys', () => {
  // Redesign keys are spread first in each locale file; an existing key with the
  // same name would win and hide the redesign text. Keep the namespaces apart.
  const SHARED_OK = new Set();
  for (const k of Object.keys(en)) {
    if (SHARED_OK.has(k)) continue;
    assert.equal(enFull[k], en[k], `en key ${k} is overridden by the legacy dictionary`);
    assert.equal(ptFull[k], pt[k], `pt key ${k} is overridden by the legacy dictionary`);
  }
});

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const DIRS = ['ds', 'shell', 'features', 'pages/redesign'];
function walk(dir) {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(jsx?|mjs)$/.test(f) ? [p] : [];
  });
}

test('every literal t() key in the redesigned UI exists in en and pt', () => {
  const missing = [];
  let count = 0;
  for (const file of DIRS.flatMap(d => walk(join(SRC, d)))) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*'([a-z][a-zA-Z0-9.]*)'/g)) {
      count += 1;
      const k = m[1];
      if (!(k in enFull) || !(k in ptFull)) missing.push(`${file.slice(SRC.length)}: ${k}`);
    }
    for (const m of src.matchAll(/(?:labelKey|titleKey|bodyKey|hintKey)\s*:\s*'([a-z][a-zA-Z0-9.]*)'/g)) {
      count += 1;
      if (!(m[1] in enFull) || !(m[1] in ptFull)) missing.push(`${file.slice(SRC.length)}: ${m[1]}`);
    }
  }
  assert.ok(count > 100, `expected many keys, found ${count}`);
  assert.deepEqual(missing, []);
});
