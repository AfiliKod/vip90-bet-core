// Five reference viewports: no horizontal overflow, the right navigation,
// usable touch targets. Screenshots go to test-results/redesign/screens.
import nodePath from 'node:path';
import { test, expect } from './fixtures.js';

const VIEWPORTS = [
  { name: 'phone-360', width: 360, height: 800, mobile: true },
  { name: 'phone-390', width: 390, height: 844, mobile: true },
  { name: 'tablet-768', width: 768, height: 1024, mobile: false },
  { name: 'laptop-1024', width: 1024, height: 768, mobile: false },
  { name: 'desktop-1440', width: 1440, height: 900, mobile: false },
];
const PAGES = [['home', '/'], ['catalog', '/catalog'], ['detail', '/catalog/dice'], ['login', '/login'], ['help', '/help-center']];

for (const vp of VIEWPORTS) {
  test.describe(vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    for (const [name, path] of PAGES) {
      test(`${name} fits the viewport`, async ({ page }, info) => {
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        await expect(page.getByTestId(vp.mobile ? 'mobile-nav' : 'sidenav')).toBeVisible();
        await expect(page.getByTestId(vp.mobile ? 'sidenav' : 'mobile-nav')).toBeHidden();
        if (vp.mobile) {
          const small = await page.getByTestId('mobile-nav').locator('a,button').evaluateAll(els =>
            els.filter(e => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).length);
          expect(small).toBe(0);
        }
        await page.screenshot({ path: nodePath.join(info.project.outputDir, 'screens', `${vp.name}-${name}.png`), fullPage: false });
      });
    }
    if (vp.mobile) {
      test('catalog keeps two columns', async ({ page }) => {
        await page.goto('/catalog');
        await expect(page.getByTestId('catalog-grid').getByRole('link').first()).toBeVisible();
        const xs = await page.getByTestId('catalog-grid').locator(':scope > *').evaluateAll(els =>
          [...new Set(els.slice(0, 4).map(e => Math.round(e.getBoundingClientRect().left)))]);
        expect(xs.length).toBeGreaterThanOrEqual(2);
      });
    }
  });
}
