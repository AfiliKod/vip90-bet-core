/**
 * Admin user slide-over "Bonuses" list (cancel one bonus): every key exists in
 * all 8 dictionaries, is non-empty and carries the same `{param}` placeholders.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import tr from './dictionaries/tr.js';
import en from './dictionaries/en.js';
import de from './dictionaries/de.js';
import es from './dictionaries/es.js';
import pt from './dictionaries/pt.js';
import ja from './dictionaries/ja.js';
import ko from './dictionaries/ko.js';
import th from './dictionaries/th.js';

const DICTIONARIES = { tr, en, de, es, pt, ja, ko, th };
const PREFIX = 'admin.userBonuses.';
const placeholdersOf = value => [...String(value).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

const ownedKeys = Object.keys(en).filter(k => k.startsWith(PREFIX)).sort();

test('admin.userBonuses keys exist', () => {
  for (const key of ['title', 'cancel', 'confirmTitle', 'confirmDebit', 'confirmNothing', 'confirmYes', 'cancelled', 'notActive']) {
    assert.ok(ownedKeys.includes(PREFIX + key), `${PREFIX}${key} missing`);
  }
});

test('admin.userBonuses keys are translated in every dictionary with the same placeholders', () => {
  for (const [lang, dict] of Object.entries(DICTIONARIES)) {
    const langKeys = Object.keys(dict).filter(k => k.startsWith(PREFIX)).sort();
    assert.deepEqual(langKeys, ownedKeys, `${lang}: key set differs`);
    for (const key of ownedKeys) {
      assert.ok(String(dict[key]).trim(), `${lang}: ${key} empty`);
      assert.deepEqual(placeholdersOf(dict[key]), placeholdersOf(en[key]), `${lang}: ${key} placeholders differ`);
    }
  }
});
