// Negative tests: the demo cannot reach real-money or commercial endpoints,
// whatever the browser sends. These hit the API directly.
import { test, expect, API } from './fixtures.js';

const LOCKED = [
  ['POST', '/api/transactions/deposit'],
  ['POST', '/api/transactions/withdraw'],
  ['GET', '/api/crypto/deposit-address'],
  ['POST', '/api/crypto/check-deposit'],
  ['POST', '/api/crypto/withdraw-request'],
  ['POST', '/api/slikair/deposit'],
  ['POST', '/api/slikair/webhook'],
];

test.describe('homologation safety', () => {
  test('environment endpoint reports the lock', async ({ request }) => {
    const r = await request.get(`${API}/api/demo/environment`);
    expect(r.status()).toBe(200);
    expect(await r.json()).toEqual({ homologation: true, realMoney: false, paymentsLocked: true });
  });

  for (const [method, path] of LOCKED) {
    test(`${method} ${path} is refused by the server`, async ({ request }) => {
      const r = await request.fetch(`${API}${path}`, {
        method,
        headers: { 'x-demo-mode': 'false', 'content-type': 'application/json' },
        data: method === 'GET' ? undefined : { amount: 10, homologation: false },
      });
      expect(r.status()).toBe(403);
      expect((await r.json()).error.code).toBe('PAYMENTS_LOCKED_HOMOLOGATION');
    });
  }

  test('commercial add-ons answer "not installed" instead of fake content', async ({ request }) => {
    for (const path of ['/api/igames/games', '/api/inhouse-provider/games']) {
      const r = await request.get(`${API}${path}`);
      expect([503, 404]).toContain(r.status());
    }
    const mods = await (await request.get(`${API}/api/modules`)).json();
    const list = Array.isArray(mods) ? mods : mods.modules || [];
    for (const id of ['betting', 'casino-content', 'inhouse-games', 'crypto-payment', 'kyc-verification']) {
      const m = list.find(x => x.id === id);
      if (m) expect(m.available).toBe(false);
    }
  });

  test('the browser never calls a third-party host on the main pages', async ({ page }) => {
    const external = [];
    page.on('request', r => {
      const u = new URL(r.url());
      if (!['localhost', '127.0.0.1'].includes(u.hostname) && !u.protocol.startsWith('data')) external.push(u.origin);
    });
    for (const p of ['/', '/catalog', '/catalog/dice', '/login', '/help-center']) {
      await page.goto(p);
      await page.waitForLoadState('networkidle');
    }
    expect([...new Set(external)]).toEqual([]);
  });

  test('no secrets or credentials are rendered or stored for guests', async ({ page }) => {
    await page.goto('/');
    const html = await page.content();
    expect(html).not.toMatch(/JWT_SECRET|MONGODB_URI|PRIVATE KEY|password\s*[:=]\s*\S{6,}/i);
    if (process.env.DEMO_PLAYER_PASSWORD) expect(html).not.toContain(process.env.DEMO_PLAYER_PASSWORD);
    const stored = await page.evaluate(() => JSON.stringify(localStorage));
    expect(stored).not.toMatch(/token|password/i);
  });
});
