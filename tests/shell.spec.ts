import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { readFile } from 'node:fs/promises'
import { readBackup } from '../src/validation'
import { sample } from '../src/sample'
import { dateKey } from '../src/utils'
import { sampleWorkspace, sampleState } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const modal = (page: Page) => page.getByRole('dialog')
async function open(page: Page, route = 'brief') {
  await page.goto('/#/' + route)
  await expect(page.locator('main')).toBeVisible()
}
test('brief, search, direct record navigation, appearance and history', async ({ page }) => {
  await open(page)
  const composer = page.getByLabel('Ask HQ anything')
  await composer.fill('A draft for tomorrow')
  await page.getByLabel('Choose AI provider', { exact: false }).click()
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible()
  await page.goBack()
  await expect(composer).toHaveValue('A draft for tomorrow')
  await composer.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('A draft for tomorrow')
  await page.keyboard.press('Control+k')
  const finder = page.getByRole('combobox')
  await expect(finder).toBeFocused()
  await finder.fill('dentist')
  await finder.press('Enter')
  await expect(modal(page).getByLabel('Title')).toHaveValue('Book a dentist appointment')
  await page.keyboard.press('Escape')
  await expect(modal(page)).toHaveCount(0)
  await button(page, 'Settings').click()
  await button(page, 'Dark').click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await button(page, 'Collapse sidebar').click()
  await page.reload()
  await expect(button(page, 'Expand sidebar')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/#\/chat$/)
  await page.goForward()
  await expect(page).toHaveURL(/#\/settings$/)
})
test('data round trip, backup restore gate, reset and persistence', async ({ page }) => {
  await open(page, 'connections')
  await page.getByRole('button', { name: /Add note/ }).click()
  await modal(page).getByLabel('Title').fill('Test notebook')
  await modal(page).locator('textarea').fill('<script>alert(1)</script>')
  await button(page, 'Save note').click()
  await page.getByRole('button', { name: /Notes and files/ }).click()
  await expect(page.getByText('<script>alert(1)</script>')).toBeVisible()
  await button(page, 'Settings').click()
  const promise = page.waitForEvent('download')
  await button(page, 'Export backup').click()
  await modal(page)
    .getByRole('radio', { name: /Plain JSON/ })
    .check()
  await button(page, 'Download backup').click()
  const backup = await promise
  const raw = await readFile(await backup.path(), 'utf8')
  expect(readBackup(raw).notes.length).toBe(2)
  expect(raw).not.toMatch(/refresh_token|access_token|apiKey|code_verifier/i)
  await button(page, 'Start fresh').click()
  await modal(page).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(page).toHaveURL(/#\/brief$/)
  await page.reload()
  await expect(page.getByText('No tasks for today', { exact: false })).toBeVisible()
  await expect(page.getByRole('heading', { name: /Alex/ })).toHaveCount(0)
  await button(page, 'Settings').click()
  await button(page, 'Restore backup').click()
  const input = modal(page).locator('input[type=file]')
  await input.setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"version":4}'),
  })
  await expect(modal(page).getByRole('alert')).toBeVisible()
  await input.setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(raw) })
  const save = modal(page).getByRole('button', { name: 'Restore backup' })
  await expect(save).toBeDisabled()
  await modal(page).getByRole('checkbox').check()
  await save.click()
  await expect(page.getByRole('heading', { name: /Alex/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: /Alex/ })).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').fill('Test notebook')
  await expect(page.getByRole('option', { name: 'Test notebook' })).toBeVisible()
})
test('calendar review, undo and text duplicate prevention', async ({ page }) => {
  await open(page, 'connections')
  const feed = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:2001',
    'DTSTART:20270401T160000',
    'DTEND:20270401T180000',
    'SUMMARY:Garden party',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  await page.getByRole('button', { name: /Import file/ }).click()
  await modal(page)
    .locator('input[type=file]')
    .setInputFiles({ name: 'local.ics', mimeType: 'text/calendar', buffer: Buffer.from(feed) })
  await expect(modal(page).getByText('1 new event')).toBeVisible()
  await button(page, 'Import').click()
  await expect(page.getByText('Garden party', { exact: true })).toBeVisible()
  await button(page, 'Undo').click()
  await expect(page.getByText('Garden party', { exact: true })).toHaveCount(0)
  const file = { name: 'Story.md', mimeType: 'text/markdown', buffer: Buffer.from('A unique example.') }
  for (let i = 0; i < 2; i++) {
    await button(page, 'Connections').click()
    await page.getByRole('button', { name: /Import file/ }).click()
    await modal(page).locator('input[type=file]').setInputFiles(file)
    if (i === 0) await button(page, 'Save note').click()
    else await expect(button(page, 'Save note')).toBeDisabled()
  }
})
test('time changes and midnight refresh on the same page', async ({ page, baseURL }) => {
  const time = new Date(2026, 11, 14, 23, 59, 45)
  await page.context().setStorageState(sampleState(baseURL, time))
  await page.clock.install({ time })
  await open(page)
  await expect(page.locator('.alpine-date')).toContainText('December 14')
  await page.clock.fastForward(40000)
  await expect(page.locator('.alpine-date')).toContainText('December 15')
  await expect(page.locator('.alpine-summary')).toContainText('2 events')
})
test('local-only operation, external network never needed at startup or during planning', async ({
  page,
}) => {
  const external: string[] = []
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1') external.push(r.url())
  })
  await open(page)
  await page.getByLabel('Ask HQ anything').fill('Plan my day')
  await page.getByLabel('Ask HQ anything').press('Enter')
  await button(page, 'Send message').click()
  await expect(page.getByText('Plan my day', { exact: true })).toBeVisible()
  await button(page, 'Daily brief').click()
  await button(page, 'Download app').click()
  await expect(modal(page).getByText(/using the local companion/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Download app')).toBeFocused()
  expect(external).toEqual([])
})
test('no horizontal scrolling and keyboard access in the smallest layout', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 650 })
  await open(page)
  await button(page, 'More').click()
  await modal(page).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Display name').fill('A'.repeat(70))
  await button(page, 'Save').click()
  await button(page, 'Brief').click()
  await expect(page.locator('h1')).not.toContainText('A'.repeat(70))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await button(page, 'New').click()
  await button(page, 'Note').click()
  await expect(modal(page).getByLabel('Title')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(button(page, 'New')).toBeFocused()
})
test('backups preserve custom text across storage events', async ({ context, page }) => {
  await open(page, 'settings')
  const other = await context.newPage()
  await open(other)
  await page.getByLabel('Display name').fill('Taylor')
  await button(page, 'Save').click()
  await expect(other.locator('h1')).toContainText('Taylor')
  const data = await other.evaluate(() => localStorage.getItem('headquarters.workspace.v1'))
  expect(readBackup(data!).profile.name).toEqual('Taylor')
  expect(dateKey()).toMatch(/^\d{4}-/)
  expect(sample().sample).toBeTruthy()
})
test('daily brief, settings, data and search accessibility checks', async ({ page }) => {
  for (const route of ['brief', 'settings', 'connections', 'notes', 'search']) {
    if (route === 'search') await page.keyboard.press('Control+k')
    else await open(page, route)
    await page.waitForTimeout(200)
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    const errors = result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])
    expect.soft(errors, route).toEqual([])
  }
})

test('a damaged saved workspace survives ordinary edits and can be replaced explicitly', async ({ page }) => {
  await open(page)
  await page.evaluate(() => localStorage.setItem('headquarters.workspace.v1', 'unreadable'))
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Could not reopen')
  await button(page, 'Settings').click()
  await button(page, 'Dark').click()
  expect(await page.evaluate(() => localStorage.getItem('headquarters.workspace.v1'))).toEqual('unreadable')
  await button(page, 'Start fresh').click()
  await modal(page).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText('No tasks for today')).toBeVisible()
  await page.reload()
  await expect(page.getByText('No tasks for today')).toBeVisible()
})
