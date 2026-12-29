import { defineConfig, devices } from '@playwright/test'

// E2E runs against a real API. INKLING_URL points at a deployed build; without it
// the suite starts the Vite dev server, which proxies to INKLING_API.
const external = process.env.INKLING_URL
const origin = external ?? 'http://localhost:5173'
// INKLING_E2E_PREVIEW=on starts every test as a reader who has the route and the person switched on,
// which is also how a build made with VITE_INKLING_PREVIEW=on starts. Tests of the pages as they are
// without them switch both off themselves.
const previewOn = process.env.INKLING_E2E_PREVIEW === 'on'
  ? { storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: 'inkling.preview', value: JSON.stringify({ journeyPaths: true, figures: true }) }] }] } }
  : {}

export default defineConfig({
  testDir: './tests',
  // A busy machine can stretch every wait; the limits can be raised for a run without editing tests.
  timeout: Number(process.env.INKLING_E2E_TIMEOUT ?? 60_000),
  expect: { timeout: Number(process.env.INKLING_E2E_EXPECT ?? 10_000) },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: process.env.INKLING_E2E_OUT ?? 'test-results',
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...previewOn,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    // The smaller of the two desktop sizes the product is accepted at.
    { name: 'desktop-720', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } } },
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: external
    ? undefined
    : { command: 'npm run dev -- --host localhost', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
})
