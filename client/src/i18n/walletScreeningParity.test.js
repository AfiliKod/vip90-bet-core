/**
 * Wallet screening tab (Compliance → Wallet screening) i18n parity: every key of the tab exists in all 8
 * dictionaries, is not empty, carries the same `{param}` placeholders, and every key the page uses exists.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import tr from './dictionaries/tr.js';
import en from './dictionaries/en.js';
import de from './dictionaries/de.js';
import es from './dictionaries/es.js';
import pt from './dictionaries/pt.js';
import ja from './dictionaries/ja.js';
import ko from './dictionaries/ko.js';
import th from './dictionaries/th.js';

const DICTIONARIES = { tr, en, de, es, pt, ja, ko, th };
const EXACT_KEYS = ['admin.compliance.tabScreening', 'admin.compliance.tabScreeningDesc'];
const owned = Object.keys(en).filter((k) => k.startsWith('admin.walletScreening.') || EXACT_KEYS.includes(k)).sort();
const placeholdersOf = (value) => [...String(value).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('wallet screening i18n parity', () => {
  test('the key list is not empty (the filter still matches)', () => {
    assert.ok(owned.length >= 30, `found ${owned.length}`);
  });

  test('every key in all 8 dictionaries, non-empty, same placeholders', () => {
    for (const key of owned) {
      for (const [lang, dict] of Object.entries(DICTIONARIES)) {
        assert.ok(key in dict, `${lang}: missing ${key}`);
        assert.ok(String(dict[key]).trim(), `${lang}: empty ${key}`);
        assert.deepEqual(placeholdersOf(dict[key]), placeholdersOf(en[key]), `${lang}: placeholders of ${key}`);
      }
    }
  });

  test('every literal key the page and its helpers use exists', () => {
    const sources = ['../pages/admin/WalletScreeningSettings.jsx', '../pages/admin/walletScreeningLogic.js', '../pages/admin/Compliance.jsx']
      .map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
    const used = [...sources.matchAll(/'(admin\.(?:walletScreening|compliance)\.[a-zA-Z.]+)'/g)].map((m) => m[1]);
    assert.ok(used.length > 20);
    for (const key of used) assert.ok(key in en, `en: missing ${key}`);
    // Template keys: every value the page can build.
    for (const v of ['off', 'report', 'enforce']) assert.ok(`admin.walletScreening.modeValue.${v}` in en);
    for (const v of ['monitor', 'enforce']) {
      assert.ok(`admin.walletScreening.rule.${v}` in en);
      assert.ok(`admin.walletScreening.ruleHint.${v}` in en);
    }
    for (const v of ['policy', 'legacy', 'default']) assert.ok(`admin.walletScreening.source.${v}` in en);
  });
});
