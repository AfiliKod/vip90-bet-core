import { test, describe } from 'node:test';
import assert from 'node:assert';
import { createHomeContentStore, DEFAULT_HOME_CONTENT, HOME_SECTION_IDS, HOME_BANNER_IDS } from '../src/pages/registry.js';

describe('HOME_SECTION_IDS / HOME_BANNER_IDS', () => {
  test('9 bölüm id\'si tanımlı', () => {
    assert.strictEqual(HOME_SECTION_IDS.length, 9);
    assert.ok(HOME_SECTION_IDS.includes('tournaments'));
    assert.ok(HOME_SECTION_IDS.includes('hero'));
  });

  test('7 banner id\'si tanımlı (4 gezinme slaydı + 3 kampanya)', () => {
    assert.strictEqual(HOME_BANNER_IDS.length, 7);
    assert.ok(HOME_BANNER_IDS.includes('deneme-bonusu'));
    assert.ok(HOME_BANNER_IDS.includes('welcome'));
    assert.ok(HOME_BANNER_IDS.includes('casino'));
  });
});

describe('createHomeContentStore', () => {
  const store = (rawValue, opts = {}) => createHomeContentStore({
    load: async () => rawValue,
    now: () => 1000,
    ttlMs: 30_000,
    ...opts,
  });

  test('DB\'de kayıt yoksa (null) varsayılan boş içeriğe düşer', async () => {
    const s = store(null);
    const content = await s.get();
    assert.deepStrictEqual(content, DEFAULT_HOME_CONTENT);
  });

  test('geçerli JSON kaydı parse edilip döner', async () => {
    const s = store(JSON.stringify({ sectionOrder: ['hero'], banners: [{ id: 'a' }] }));
    const content = await s.get();
    assert.deepStrictEqual(content, { sectionOrder: ['hero'], banners: [{ id: 'a' }] });
  });

  test('hiddenSections kayıtlıysa döner, yoksa alan hiç eklenmez', async () => {
    const withHidden = await store(JSON.stringify({ sectionOrder: ['hero'], hiddenSections: ['tournaments'], banners: [] })).get();
    assert.deepStrictEqual(withHidden, { sectionOrder: ['hero'], banners: [], hiddenSections: ['tournaments'] });
    const legacy = await store(JSON.stringify({ sectionOrder: ['hero'], banners: [] })).get();
    assert.ok(!('hiddenSections' in legacy));
  });

  test('bozuk JSON varsayılana düşer, throw etmez', async () => {
    const s = store('{not valid json');
    const content = await s.get();
    assert.deepStrictEqual(content, DEFAULT_HOME_CONTENT);
  });

  test('eksik alanlar (sectionOrder veya banners yok) boş diziye tamamlanır', async () => {
    const s = store(JSON.stringify({ sectionOrder: ['hero'] }));
    const content = await s.get();
    assert.deepStrictEqual(content, { sectionOrder: ['hero'], banners: [] });
  });

  test('load patlarsa varsayılana düşer, throw etmez', async () => {
    const s = createHomeContentStore({ load: async () => { throw new Error('db down'); }, now: () => 1000 });
    const content = await s.get();
    assert.deepStrictEqual(content, DEFAULT_HOME_CONTENT);
  });

  test('null değer de (henüz hiç kaydedilmemiş) doğru cache\'lenir, tekrar tekrar load çağırmaz', async () => {
    let calls = 0;
    const s = createHomeContentStore({ load: async () => { calls++; return null; }, now: () => 1000 });
    await s.get();
    await s.get();
    assert.strictEqual(calls, 1);
  });

  test('invalidate() önbelleği temizler', async () => {
    let calls = 0;
    const s = createHomeContentStore({ load: async () => { calls++; return null; }, now: () => 1000 });
    await s.get();
    s.invalidate();
    await s.get();
    assert.strictEqual(calls, 2);
  });
});
