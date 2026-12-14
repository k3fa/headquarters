// Test the built site's real download links on a disposable loopback origin.
// The companion itself normally runs on 4317 and hides this download.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { unzipSync } from 'fflate'
import { createCompanion } from '../companion/server.mjs'

test('Settings and the download dialog deliver the exact verified portable ZIP', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hq-download-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const server = await createCompanion({ directory: home })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.HQ_BROWSER || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
  })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const page = await context.newPage()
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(origin + '/')
      ? route.continue()
      : route.abort(),
  )
  await page.goto(origin)
  await page.getByRole('button', { name: 'Skip setup', exact: true }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const checksums = await page.evaluate(async () => (await fetch('/SHA256SUMS.txt')).text())
  const packageInfo = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  for (const container of ['main', 'dialog']) {
    if (container === 'dialog') await page.getByRole('button', { name: 'Download app', exact: true }).click()
    const link = page.getByRole(container).getByRole('link', { name: 'Download ZIP', exact: true })
    const pending = page.waitForEvent('download')
    await link.click()
    const download = await pending
    assert.equal(download.suggestedFilename(), 'Headquarters.zip')
    const bytes = await readFile(await download.path())
    const hash = createHash('sha256').update(bytes).digest('hex')
    assert.ok(checksums.split('\n').includes(hash + '  Headquarters.zip'))
    const files = unzipSync(bytes)
    const metadata = JSON.parse(new TextDecoder().decode(files['Headquarters/release.json']))
    assert.equal(metadata.version, packageInfo.version)
    assert.ok(files['Headquarters/companion/server.mjs'])
    assert.ok(files['Headquarters/Start Headquarters.command'])
    assert.ok(files['Headquarters/Start Headquarters.cmd'])
    assert.ok(files['Headquarters/Start Headquarters.sh'])
  }
})
