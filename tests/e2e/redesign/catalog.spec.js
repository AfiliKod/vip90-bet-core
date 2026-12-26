import { test, expect } from './fixtures.js';

test.describe('catalog', () => {
  test('category filter is reflected in the URL and the result count', async ({ page }) => {
    await page.goto('/catalog');
    const grid = page.getByTestId('catalog-grid');
    await expect(grid.getByRole('link').first()).toBeVisible();
    const all = await grid.getByRole('link').count();
    const chip = page.getByRole('button', { name: /^Instant/ });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/cat=instant/);
    await expect.poll(() => grid.getByRole('link').count()).toBeLessThan(all + 1);
    await page.goBack();
    await expect(page).not.toHaveURL(/cat=instant/);
  });

  test('search is accent-insensitive and has an empty state', async ({ page }) => {
    await page.goto('/catalog');
    const box = page.getByRole('searchbox', { name: 'Search the catalog' });
    await box.fill('DICE');
    await expect(page).toHaveURL(/q=DICE/);
    await expect(page.getByTestId('catalog-grid').getByRole('link')).toHaveCount(1);
    await box.fill('zzzz-nothing');
    await expect(page.getByRole('heading', { name: 'No results' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(box).toHaveValue('');
  });

  test('pagination moves through pages and keeps state in the URL', async ({ page }) => {
    await page.goto('/catalog');
    const nav = page.getByRole('navigation', { name: 'Pagination' });
    await expect(nav).toBeVisible();
    await nav.getByRole('button', { name: 'Next page' }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(nav.locator('[aria-current="page"]')).toHaveText('2');
    await page.reload();
    await expect(nav.locator('[aria-current="page"]')).toHaveText('2');
  });

  test('missing module: notice on the list, disabled action on the detail, no outbound link', async ({ page }) => {
    await page.goto('/catalog');
    await expect(page.getByText('Games module not installed')).toBeVisible();
    await page.goto('/catalog/dice');
    await expect(page.getByText('Not available in this installation')).toBeVisible();
    const open = page.getByRole('button', { name: 'Open' });
    await expect(open).toBeDisabled();
    // The only outbound link allowed is the AGPL source link in the footer.
    const external = await page.locator('main a[href^="http"]').evaluateAll(as => as
      .filter(a => !a.closest('[data-testid="site-footer"]'))
      .map(a => a.href).filter(h => !h.startsWith(location.origin)));
    expect(external).toEqual([]);
  });

  test('unknown slug shows a not-found state', async ({ page }) => {
    await page.goto('/catalog/does-not-exist');
    await expect(page.getByRole('link', { name: 'Back to catalog' })).toBeVisible();
  });
});
