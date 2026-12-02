import { defineConfig, devices } from '@playwright/test';

// Everything runs against a production build with VITE_API_MOCK=1: MockApi + MockAuth, no server, no Google.
const BASE = 'http://127.0.0.1:5292';
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 4,
  reporter: [['list']],
  use: { baseURL: BASE, trace: 'retain-on-failure', timezoneId: 'America/Toronto', locale: 'en-CA' },
  projects: [
    { name: 'desktop', testIgnore: /phone\.spec\.ts/, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'phone', testMatch: /phone\.spec\.ts/, use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: [{ command: 'npm run build:mock && npm run preview:mock', url: BASE, reuseExistingServer: !process.env.CI, timeout: 180_000 }],
});
