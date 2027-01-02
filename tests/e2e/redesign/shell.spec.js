import { test, expect } from './fixtures.js';

const PAGES = ['/', '/catalog', '/catalog/dice', '/login', '/help-center', '/this-does-not-exist'];

test.describe('shell', () => {
  for (const path of PAGES) {
    test(`demo notice is visible on ${path}`, async ({ page }) => {
      await page.goto(path);
      const banner = page.getByTestId('demo-banner');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('no real money');
      await expect(page.getByTestId('site-footer')).toContainText('18+');
    });
  }

  test('404 page for unknown routes', async ({ page }) => {
    await page.goto('/this-does-not-exist');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
  });

  test('skip link is the first tab stop and moves focus to main', async ({ page }) => {
    await page.goto('/catalog');
    await page.waitForLoadState('networkidle');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
  });

  test('language switch translates the UI and updates <html lang>', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.getByTestId('language-select').selectOption('pt');
    await expect(page.getByTestId('demo-banner')).toContainText('sem dinheiro real');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await page.reload();
    await expect(page.getByTestId('demo-banner')).toContainText('sem dinheiro real');
    await page.getByTestId('language-select').selectOption('es');
    await expect(page.getByTestId('demo-banner')).toContainText('sin dinero real');
  });

  test('side navigation marks the current page and labels missing modules', async ({ page }) => {
    await page.goto('/catalog');
    const nav = page.getByTestId('sidenav');
    await expect(nav.getByRole('link', { name: /Catalog/ })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: /Sports/ })).toContainText('Off');
  });

  test.describe('mobile', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('bottom bar replaces the side nav; drawer traps focus and restores it', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('sidenav')).toBeHidden();
      const bar = page.getByTestId('mobile-nav');
      await expect(bar).toBeVisible();
      const menu = bar.getByRole('button', { name: /Menu/ });
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await menu.click();
      const drawer = page.getByRole('dialog', { name: 'Menu' });
      await expect(drawer).toBeVisible();
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
      for (let i = 0; i < 15; i += 1) {
        await page.keyboard.press('Tab');
        expect(await drawer.evaluate(d => d.contains(document.activeElement))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(menu).toBeFocused();
    });

    test('drawer closes on navigation', async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('mobile-nav').getByRole('button', { name: /Menu/ }).click();
      await page.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name: /Help centre/ }).click();
      await expect(page).toHaveURL(/\/help-center$/);
      await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden();
    });
  });
});
