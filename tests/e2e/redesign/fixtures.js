import { test as base, expect } from '@playwright/test';

export const API = process.env.E2E_API_ORIGIN || 'http://localhost:3001';

/** Every page starts in a known locale with the cookie notice answered. */
export const test = base.extend({
  uiLocale: ['en', { option: true }],
  page: async ({ page, uiLocale }, use) => {
    await page.addInitScript(l => {
      if (!sessionStorage.getItem('e2e-init')) {
        localStorage.setItem('locale', l);
        localStorage.setItem('cookie-consent:v1', JSON.stringify({ version: '1.0', timestamp: new Date().toISOString(), prefs: { necessary: true } }));
        sessionStorage.setItem('e2e-init', '1');
      }
    }, uiLocale);
    await use(page);
  },
});
export { expect };

export const uniqueName = prefix => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const TEST_PASSWORD = `E2e${Math.random().toString(36).slice(2, 10)}9X`;
