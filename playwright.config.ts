// The run through everything, in a real browser: npm run e2e
import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

// The browser to use: the one named, else the system's Chromium, else Playwright's own. On GitHub it
// is Playwright's own, which the workflow installs.
const chromium = process.env.WATCHBILL_CHROMIUM
  || (!process.env.CI && existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 60_000,
  reporter: 'list',
  use: { launchOptions: { executablePath: chromium } },
})
