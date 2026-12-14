import { chromium } from '@playwright/test'
import { tsImport } from 'tsx/esm/api'
const { sampleState } = await tsImport('../tests/sampleWorkspace.ts', import.meta.url)
const origin = 'http://127.0.0.1:4317'
const clock = new Date(2026, 11, 14, 8, 35)
const browser = await chromium.launch({ executablePath: process.env.HQ_BROWSER || '/usr/bin/chromium' })
const folder = process.env.HQ_CAPTURES || '/workspace/QA'
for (const width of (process.env.WIDTHS || '1440 390 320 1024').split(' ').map(Number)) {
  const page = await browser.newPage({
    viewport: { width, height: width > 800 ? 960 : 844 },
    serviceWorkers: 'block',
    storageState: sampleState(origin, clock),
  })
  page.on('pageerror', (e) => console.error(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') console.error(e.text().slice(0, 140))
  })
  await page.clock.setFixedTime(clock)
  for (const route of process.argv.slice(2).length ? process.argv.slice(2) : ['brief']) {
    await page.goto(origin + '/#/' + route)
    await page.locator('main').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(220)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    if (overflow) console.log(width, route, 'overflow', overflow)
    await page.screenshot({
      fullPage: true,
      path: folder + '/' + route.replaceAll('/', '-') + '-' + width + '.png',
    })
  }
  await page.close()
}
await browser.close()
