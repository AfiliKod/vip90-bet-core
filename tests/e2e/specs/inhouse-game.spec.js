import { test, expect } from '@playwright/test';
import { getDb } from '../utils/db-helpers.js';

/**
 * In-house oyun açılış akışı (2026-10-08).
 *
 * Bu spec'in amacı uçtan uca bir bahis oynamak DEĞİL (para hareketi gerektirir,
 * test veritabanında bilinçli olarak yapılmaz); kapatılan risklerden biri
 * "in-house oyunların hiç e2e kapsamı yok"tı. Buradaki kapı, sunucu tarafında
 * eklenen 18+ kapısının istemciye doğru taşınması:
 *
 *   1. launch 403 AGE_CONFIRMATION_REQUIRED → 18+ onay ekranı
 *   2. onay POST /auth/age-confirm → launch tekrar denenir
 *   3. yetersiz bakiye → InsufficientBalanceScreen (mevcut davranış korunur)
 *   4. oyun URL'si gelirse iframe src'e yazılır
 *
 * The browser cases below stub `/api/inhouse-provider/launch` with `page.route`: they test the
 * client's handling of the answers, never the server. They did not catch the 18+ gate being bypassed
 * on the server (CORE's gate ran before authentication and let every launch through). The
 * "through the real CORE layers" cases at the end therefore call the real launch endpoint with no
 * route stub, as a fresh player without an age record, and check what CORE itself answers.
 * (CORE ships a stub `InhouseGameLauncher`; the browser cases need the licensed launcher.)
 * The same layers are covered without a browser in `server/test/ageGateLaunch.test.js`.
 */

const GAME = 'dice';

test.describe('In-house oyun açılışı', () => {
  test.beforeEach(async ({ page }) => {
    // Test kullanıcısıyla oturum aç (yardımcılar: tests/e2e/utils/auth-helpers.js)
    await page.goto('/login');
    await page.waitForLoadState('networkidle');
  });

  test('18+ onayı yoksa onay ekranını gösterir ve onaydan sonra oyunu açar', async ({ page }) => {
    let confirmCalls = 0;
    let launchCalls = 0;

    await page.route('**/api/inhouse-provider/launch', async (route) => {
      launchCalls += 1;
      if (confirmCalls === 0) {
        // The server gate's real answer (middleware/error.js shape: `{ error: { code, message } }`)
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'AGE_CONFIRMATION_REQUIRED', message: 'Casino oyunlarına erişmek için 18 yaşından büyük olduğunu onaylamalısın' } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url: '/games-host-placeholder/index.html?token=stub' }),
      });
    });

    await page.route('**/api/auth/age-confirm', async (route) => {
      confirmCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'ok', ageConfirmedAt: new Date().toISOString(), verified: false, ageConsent: true }),
      });
    });

    await page.goto(`/games/${GAME}`);
    await page.waitForLoadState('networkidle');

    // 1) 18+ onay ekranı
    await expect(page.getByRole('button', { name: /18 yaşından büyük olduğumu onaylıyorum/i })).toBeVisible();
    expect(launchCalls).toBeGreaterThanOrEqual(1);

    // 2) onay → launch yeniden denenir ve iframe yazılır
    await page.getByRole('button', { name: /18 yaşından büyük olduğumu onaylıyorum/i }).click();
    await expect(page.locator('iframe')).toHaveAttribute('src', /games-host-placeholder/, { timeout: 15_000 });
    expect(confirmCalls).toBe(1);
    expect(launchCalls).toBe(2);
  });

  test('yetersiz bakiye ekranı gösterilir (mevcut davranış bozulmadı)', async ({ page }) => {
    await page.route('**/api/inhouse-provider/launch', (route) => route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'INSUFFICIENT_BALANCE', error: 'Yetersiz bakiye' }),
    }));

    await page.goto(`/games/${GAME}`);
    await page.waitForLoadState('networkidle');

    await expect(page.getByText(/yetersiz bakiye/i).first()).toBeVisible();
    await expect(page.locator('iframe')).toHaveCount(0);
  });

  test('bilinmeyen oyun kimliği 404 sayfasına düşer (gerçek 404 altyapısı)', async ({ page }) => {
    const res = await page.goto('/games/boyle-bir-oyun-yok');
    expect(res?.status()).toBe(404);
    await expect(page.locator('body')).toContainText(/404|bulunamadı|not found/i);
  });
});

// ── In-house launch through the real CORE layers (no route stubs) ─────────────────────────────────
const API_URL = process.env.E2E_API_URL || 'http://localhost:3000/api';
// bcrypt hash of 'password123' (the same hash global-setup.js seeds).
const PASSWORD_HASH = '$2a$10$3nUWNXXKS87dqY4fpGf/QOlVRJt60JfPA6CxlXfVtDOo10K3OUVBO';

test.describe('In-house launch through the real CORE layers', () => {
  let player;

  test.beforeEach(async ({ request }) => {
    // A fresh player per test: no 18+ record, a positive balance (so a refusal is CORE's, not the
    // router's zero-balance check).
    const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const username = `e2e_inhouse_${tag}`;
    const now = new Date();
    const db = await getDb();
    const { insertedId } = await db.collection('users').insertOne({
      username, email: `${username}@betzone.test`, password: PASSWORD_HASH,
      balance: 100, bonusBalance: 0, emailVerified: true, isActive: true, createdAt: now, updatedAt: now,
    });
    const login = await request.post(`${API_URL}/auth/login`, { data: { username, password: 'password123' } });
    expect(login.ok(), await login.text()).toBe(true);
    player = { id: insertedId, token: (await login.json()).accessToken };
  });

  const launch = (request, token, gameId = GAME) => request.post(`${API_URL}/inhouse-provider/launch`, {
    data: { gameId },
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const errorCode = (body) => body?.error?.code ?? body?.code ?? null;

  async function skipUnlessModuleUsable(res) {
    const body = await res.json().catch(() => ({}));
    const code = errorCode(body) ?? body?.error;
    test.skip(res.status() === 503 && ['MODULE_DISABLED', 'MODULE_NOT_INSTALLED'].includes(code),
      `in-house games not usable on this install (${code}): the CORE launch layers are not reached`);
    return body;
  }

  test('a launch without a token is refused with 401 before any other layer', async ({ request }) => {
    const res = await launch(request, null);
    await skipUnlessModuleUsable(res);
    expect(res.status()).toBe(401);
  });

  test('a player without an 18+ record gets the real 403 AGE_CONFIRMATION_REQUIRED and no session', async ({ request }) => {
    const res = await launch(request, player.token);
    const body = await skipUnlessModuleUsable(res);
    expect(res.status()).toBe(403);
    expect(errorCode(body)).toBe('AGE_CONFIRMATION_REQUIRED');
    const db = await getDb();
    expect(await db.collection('inhouseplaysessions').countDocuments({ userId: player.id })).toBe(0);
  });

  test('after the 18+ confirmation the gate lets the launch through; a refused launch leaves no active session', async ({ request }) => {
    const first = await launch(request, player.token);
    await skipUnlessModuleUsable(first);
    expect(errorCode(await first.json())).toBe('AGE_CONFIRMATION_REQUIRED');

    const confirm = await request.post(`${API_URL}/auth/age-confirm`, {
      data: { confirmed: true },
      headers: { authorization: `Bearer ${player.token}` },
    });
    expect(confirm.ok(), await confirm.text()).toBe(true);

    const second = await launch(request, player.token);
    const body = await second.json().catch(() => ({}));
    expect(errorCode(body)).not.toBe('AGE_CONFIRMATION_REQUIRED');
    // Without a reachable provider the router refuses (e.g. 503); with one it answers 200. Either
    // way an active session exists only for a successful launch.
    const db = await getDb();
    const active = await db.collection('inhouseplaysessions').countDocuments({ userId: player.id, status: 'active' });
    expect(active).toBe(second.ok() ? 1 : 0);
  });
});
