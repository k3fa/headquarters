// Explicitly run against a desktop companion and an already installed local Ollama model.
// This opens a clean browser context with a synthetic sample workspace.
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { createCompanion } from '../companion/server.mjs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
const { sampleState } = await tsImport('../tests/sampleWorkspace.ts', import.meta.url)
const server = await createCompanion({ directory: await mkdtemp(join(tmpdir(), 'hq-demo-')) })
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ executablePath: process.env.HQ_BROWSER || '/usr/bin/chromium' })
const origin = 'http://127.0.0.1:' + server.address().port
const page = await browser.newPage({
  viewport: { width: 1280, height: 900 },
  storageState: sampleState(origin),
})
const button = (name) => page.getByRole('button', { name, exact: true })
const external = []
await page.route('**/*', (route) => {
  if (new URL(route.request().url()).hostname !== '127.0.0.1') {
    external.push(route.request().url())
    return route.abort()
  }
  return route.continue()
})
try {
  await page.goto(origin + '/#/connections')
  await page
    .getByRole('group', { name: 'Ollama' })
    .getByRole('button', { name: 'Connect' })
    .click({ timeout: 5000 })
  await button('Check installed models').click()
  const use = page.getByRole('dialog').getByRole('button', { name: 'Use in chat' })
  await use.waitFor({ timeout: 10000 })
  const select = page.getByLabel('Installed model')
  if (process.env.HQ_MODEL) await select.selectOption(process.env.HQ_MODEL)
  console.log('Using', await select.inputValue())
  await use.click()
  const prompt = 'Add a task called Water the basil for tomorrow at 9 AM.'
  await page.getByRole('textbox', { name: 'Message' }).fill(prompt)
  await button('Send message').click()
  await page.locator('.hq-ai-response .hq-ai-byline, [role=alert]').first().waitFor({ timeout: 125000 })
  console.log(await page.locator('main').innerText())
  if (process.env.HQ_CAPTURES) await page.screenshot({ path: process.env.HQ_CAPTURES + '/ollama.png' })
  const tasks = () => page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')).tasks)
  assert.equal((await tasks()).length, 8)
  await page.getByRole('button', { name: /^Apply/ }).click({ timeout: 3000 })
  await page.getByText('Changes applied', { exact: true }).waitFor({ timeout: 5000 })
  const created = (await tasks()).slice(8)
  assert.equal(created.length, 1)
  assert.match(created[0].title, /basil/i)
  assert.equal(created[0].time, '09:00')
  const tomorrow = await page.evaluate(() => {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    return d.toLocaleDateString('sv-SE')
  })
  assert.equal(created[0].date, tomorrow)
  console.log('Successfully applied one reviewed task:', created[0].title, created[0].date, created[0].time)
  if (process.env.HQ_REVIEW_EDITS) {
    await page.getByRole('button', { name: /^Add context/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Choose individual tasks', { exact: true }).click()
    await dialog.getByRole('checkbox', { name: /basil/i }).check()
    const preview = await dialog.locator('.hq-ai-preview pre').innerText()
    assert.ok(!preview.includes('Atlas') && !preview.includes(created[0].id))
    await button('Use selection').click()
    const review = async (request, title, suffix) => {
      const before = await tasks()
      await page.getByRole('textbox', { name: 'Message' }).fill(request)
      await button('Send message').click()
      await page
        .locator('.hq-ai-response .hq-ai-byline')
        .nth(suffix === 'move' ? 1 : 2)
        .waitFor({ timeout: 125000 })
      console.log(await page.locator('.hq-ai-response').last().innerText())
      await page.getByText(title, { exact: true }).waitFor({ timeout: 4000 })
      assert.deepEqual(await tasks(), before)
      // The review action should already be visible above the composer before
      // any automatic scrolling by Playwright.
      await page.waitForFunction(
        () => {
          const action = document.querySelector('.hq-ai-row-controls .primary')
          if (!action) return false
          const box = action.getBoundingClientRect()
          const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          return target && action.contains(target)
        },
        undefined,
        { timeout: 5000 },
      )
      if (process.env.HQ_CAPTURES)
        await page.screenshot({ path: process.env.HQ_CAPTURES + '/ollama-' + suffix + '.png' })
      await button('Apply changes').click()
      await button('Apply changes').waitFor({ state: 'hidden' })
      const after = await tasks()
      assert.equal(after.length, before.length)
      assert.deepEqual(after.slice(0, 8), before.slice(0, 8))
      return after[8]
    }
    const moved = await review('Move ' + created[0].title + ' to tomorrow at 2 PM', 'Reschedule task', 'move')
    assert.deepEqual(moved, { ...created[0], time: '14:00' })
    const done = await review('Mark ' + created[0].title + ' as done', 'Complete task', 'finish')
    assert.deepEqual(done, { ...moved, status: 'Done' })
    console.log('Verified both reviewed task changes with a real local model.')
  }
  assert.deepEqual(external, [])
} finally {
  await browser.close()
  server.close()
}
