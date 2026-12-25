import { defineConfig } from '@playwright/test'

/** A timezone where it is about ten in the morning, so that "today" cannot end while the tests run. */
function morning(): string {
  const zones = ['Pacific/Pago_Pago', 'Pacific/Honolulu', 'Pacific/Gambier', 'Pacific/Pitcairn', 'America/Phoenix', 'America/Costa_Rica', 'America/Bogota', 'America/Puerto_Rico', 'America/Sao_Paulo', 'America/Noronha',
    'Atlantic/Cape_Verde', 'Africa/Abidjan', 'Africa/Lagos', 'Africa/Johannesburg', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Brisbane', 'Pacific/Guadalcanal', 'Pacific/Tarawa']
  return zones[(10 - new Date().getUTCHours() + 24 + 11) % 24]! // the list starts at UTC-11
}
process.env.E2E_ZONE ??= morning()

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/setup.ts',
  fullyParallel: true,
  workers: 5,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [['list']],
  use: {
    // Edge is part of Windows. Elsewhere: npx playwright install chromium
    channel: process.env.E2E_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    timezoneId: process.env.E2E_ZONE, locale: 'en-US', serviceWorkers: 'block', screenshot: 'only-on-failure', trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', testIgnore: /phone/, use: { viewport: { width: 1280, height: 800 } } },
    { name: 'phone', testMatch: /phone/, use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } },
  ],
})
