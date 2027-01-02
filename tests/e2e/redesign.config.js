// Playwright config for the redesigned player UI in homologation mode.
//
// Unlike playwright.config.js it does not start servers: it runs against the
// local homologation stack described in docs/DEMO.md (API with
// HOMOLOGATION_MODE=true on :3001, Vite on :5173 started with
// VITE_PLAYER_UI=redesign). Nothing external is called.
//
//   npm run test:e2e:redesign
//   DEMO_PLAYER_PASSWORD=… npm run test:e2e:redesign   # also runs the seeded-player login
import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5173';

export default defineConfig({
  testDir: './redesign',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45000,
  expect: { timeout: 10000 },
  outputDir: '../test-results/redesign',
  reporter: [['list'], ['html', { outputFolder: '../playwright-report/redesign', open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
