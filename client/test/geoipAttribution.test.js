import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useBrandingStore } from '../src/store/brandingStore.js';

function read(rel) {
  return readFileSync(resolve(process.cwd(), rel), 'utf8');
}

test('brandingStore defaults geoipAttribution to false and stores boolean flag', () => {
  useBrandingStore.setState({ siteName: null, logo: null, legalEntity: null, geoipAttribution: false, loaded: false });
  assert.equal(useBrandingStore.getState().geoipAttribution, false);

  useBrandingStore.getState().setBranding({ siteName: 'Demo' }, { geoipAttribution: true });
  assert.equal(useBrandingStore.getState().geoipAttribution, true);

  useBrandingStore.getState().setBranding({ siteName: 'Demo' }, { geoipAttribution: false });
  assert.equal(useBrandingStore.getState().geoipAttribution, false);
});

test('Footer, LegalLayout and BrandingInjector wire DB-IP attribution behind geoipAttribution', () => {
  const injector = read('client/src/branding/BrandingInjector.jsx');
  assert.match(injector, /geoipAttribution/);

  for (const file of ['client/src/components/Footer.jsx', 'client/src/pages/legal/LegalLayout.jsx']) {
    const src = read(file);
    assert.match(src, /geoipAttribution/, `${file} must read geoipAttribution`);
    assert.match(src, /href="https:\/\/db-ip\.com"/, `${file} must link to https://db-ip.com`);
    assert.match(src, /IP geolocation by DB-IP/, `${file} must display exact DB-IP attribution text`);
  }
});
