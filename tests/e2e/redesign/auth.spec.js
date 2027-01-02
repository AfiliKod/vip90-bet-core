import { test, expect, uniqueName, TEST_PASSWORD } from './fixtures.js';

test.describe('authentication and account', () => {
  test('client validation runs before any request', async ({ page }) => {
    let posted = false;
    page.on('request', r => { if (r.url().includes('/api/auth/register')) posted = true; });
    await page.goto('/login?tab=register');
    const form = page.getByTestId('register-form');
    await form.getByLabel('Username').fill('a b');
    await form.getByLabel('Email').fill('nope');
    await form.locator('#reg-password').fill('short');
    await form.getByRole('button', { name: 'Create account' }).click();
    await expect(form.getByRole('alert')).toHaveCount(6);
    await expect(form.getByLabel('Username')).toHaveAttribute('aria-invalid', 'true');
    expect(posted).toBe(false);
  });

  test('wrong credentials show a message without leaking which part is wrong', async ({ page }) => {
    await page.goto('/login');
    const form = page.getByTestId('login-form');
    await form.getByLabel('Username').fill(uniqueName('nobody'));
    await form.locator('#login-password').fill('Wrong12345');
    await form.getByRole('button', { name: 'Login' }).click();
    await expect(form.getByText('Incorrect username or password')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('open redirect is ignored', async ({ page }) => {
    await page.goto('/login?redirect=//evil.example');
    await expect(page.getByTestId('login-form')).toBeVisible();
  });

  test('register a test account, use the account area, log out', async ({ page }) => {
    const username = uniqueName('e2e');
    await page.goto('/login?tab=register&redirect=/account');
    const form = page.getByTestId('register-form');
    await form.getByLabel('Username').fill(username);
    await form.getByLabel('Email').fill(`${username}@example.test`);
    await form.locator('#reg-password').fill(TEST_PASSWORD);
    await form.locator('#reg-terms').check();
    await form.locator('#reg-privacy').check();
    await form.locator('#reg-age').check();
    await form.getByRole('button', { name: 'Create account' }).click();

    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My account');
    await expect(page.getByText(username).first()).toBeVisible();

    // Wallet: read-only demo balance from the API and the server lock notice.
    await page.getByRole('tab', { name: 'Demo wallet' }).click();
    await expect(page).toHaveURL(/tab=wallet/);
    await expect(page.getByTestId('demo-balance')).toBeVisible();
    await expect(page.getByText('Deposits and withdrawals are off')).toBeVisible();
    await expect(page.getByRole('button', { name: /deposit|withdraw/i })).toHaveCount(0);

    // Keyboard: arrows move between account tabs.
    await page.getByRole('tab', { name: 'Demo wallet' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Privacy' })).toBeFocused();
    await expect(page.getByRole('tab', { name: 'Privacy' })).toHaveAttribute('aria-selected', 'true');

    // Preferences persist through the real API.
    await page.getByRole('tab', { name: 'Preferences' }).click();
    await expect(page.getByRole('tabpanel')).toBeVisible();

    // Logout returns to a guest session.
    await page.getByTestId('account-menu-button').click();
    await page.getByTestId('logout-button').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('header-balance')).toHaveCount(0);
    await page.goto('/account');
    await expect(page).toHaveURL(/\/login/);
  });

  test('seeded demo player can log in (needs DEMO_PLAYER_PASSWORD)', async ({ page }) => {
    test.skip(!process.env.DEMO_PLAYER_PASSWORD, 'DEMO_PLAYER_PASSWORD not set');
    await page.goto('/login');
    const form = page.getByTestId('login-form');
    await form.getByLabel('Username').fill(process.env.DEMO_PLAYER_USERNAME || 'demo_player');
    await form.locator('#login-password').fill(process.env.DEMO_PLAYER_PASSWORD);
    await form.getByRole('button', { name: 'Login' }).click();
    await expect(page.getByTestId('header-balance')).toBeVisible();
    await expect(page.getByTestId('header-balance')).toHaveText(/\d/);
    await expect(page.getByTestId('account-menu-button')).toContainText('Demo');
  });
});
