import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  timeout: 30000,
  expect: { timeout: 5500 },
  workers: 3,
  outputDir: 'test-results',
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:4317',
    viewport: { width: 1440, height: 960 },
    serviceWorkers: 'block',
    launchOptions: {
      executablePath:
        process.env.HQ_BROWSER || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    },
  },
})
