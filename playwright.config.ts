import { defineConfig, devices } from '@playwright/test';

// Ports 5183/4183 are this lane's allocation; 4184 serves a second build of the same source with
// public sync keys pointing at a host that does not exist (tests/e2e/sync.spec.ts). Loopback only.
const SYNC_SPEC = /sync\.spec\.ts/;
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: [['list']],
  // A fixed zone so "today" and the browser's default zone do not depend on the host (F-05).
  use: { baseURL: 'http://127.0.0.1:4183', trace: 'retain-on-failure', timezoneId: 'America/Toronto', locale: 'en-GB' },
  projects: [
    { name: 'desktop', testIgnore: SYNC_SPEC, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'phone', testIgnore: SYNC_SPEC, use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
    { name: 'sync-build', testMatch: SYNC_SPEC, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, baseURL: 'http://127.0.0.1:4184' } },
  ],
  webServer: [
    { command: 'npm run build && npm run preview', url: 'http://127.0.0.1:4183', reuseExistingServer: false, timeout: 90_000 },
    { command: 'npm run serve:syncfixture', url: 'http://127.0.0.1:4184', reuseExistingServer: false, timeout: 90_000 },
  ],
});
