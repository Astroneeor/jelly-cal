import { defineConfig, devices } from '@playwright/test';

// 4183 serves the normal build (no Google client id: local calendar only). 4184 serves a build with
// VITE_GOOGLE_MOCK=1, which swaps Google for an in-memory fake so the two-way flows can be exercised.
const MOCK = /google\.spec\.ts/;
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4183', trace: 'retain-on-failure', timezoneId: 'America/Toronto', locale: 'en-GB' },
  projects: [
    { name: 'desktop', testIgnore: [MOCK, /phone\.spec\.ts/], use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: 'phone', testIgnore: MOCK, testMatch: /phone\.spec\.ts/, use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
    { name: 'mock-google', testMatch: MOCK, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:4184' } },
  ],
  webServer: [
    { command: 'npm run build && npm run preview', url: 'http://127.0.0.1:4183', reuseExistingServer: false, timeout: 120_000 },
    { command: 'npm run serve:mockgoogle', url: 'http://127.0.0.1:4184', reuseExistingServer: false, timeout: 120_000 },
  ],
});
