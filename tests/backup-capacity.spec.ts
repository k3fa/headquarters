import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { empty } from '../src/sample'
import { readBackup } from '../src/validation'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const key = 'headquarters.workspace.v1'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k)!, key)
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

test('a full 4,000,000-unit backup survives the restore marker, reload and re-export', async ({ page }) => {
  test.setTimeout(60_000)
  const data = empty()
  data.profile.name = 'Orchard'
  data.notes = Array.from({ length: 40 }, (_, i) => ({
    id: 'n' + i,
    title: '庭園 · دفتر · 🌻 ' + i,
    text: i === 39 ? '' : (i < 2 ? '植' : 'ñ').repeat(100_000),
    updated: '2026-12-15T00:00:00.000Z',
  }))
  data.notes[39].text = 'a'.repeat(4_000_000 - JSON.stringify(data).length)
  const payload = JSON.stringify(data)
  expect(payload.length).toBe(4_000_000)
  expect(Buffer.byteLength(payload)).toBeGreaterThan(4_000_000)

  await page.goto('/#/settings')
  await button(page, 'Restore backup').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'orchard.json',
    mimeType: 'application/json',
    buffer: Buffer.from(payload),
  })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Restore backup' }).click()
  await expect(page).toHaveURL(/#\/brief$/)
  await page.reload()
  await expect(page.locator('h1')).toContainText('Orchard')
  await expect(page.getByRole('alert')).toHaveCount(0)

  await button(page, 'Settings').click()
  await button(page, 'Export backup').click()
  await dialog.getByRole('radio', { name: /Plain JSON/ }).check()
  const pending = page.waitForEvent('download')
  await button(page, 'Download backup').click()
  const exported = await readFile(await (await pending).path(), 'utf8')
  expect(exported).not.toContain('workspaceGeneration')
  expect(digest(JSON.stringify(readBackup(exported)))).toBe(digest(JSON.stringify(readBackup(payload))))
})

test('an import past 10,000 events preserves the saved workspace and the pending copy until undo', async ({
  page,
}) => {
  test.setTimeout(60_000)
  const data = empty()
  // Keep the existing records outside the imported date's schedule.
  data.events = Array.from({ length: 10_000 }, (_, i) => ({
    id: 'e' + i,
    title: 'Event ' + i,
    date: new Date(Date.UTC(2050, 0, i + 1)).toISOString().slice(0, 10),
    time: '10:15',
    duration: 30,
    color: 'blue',
    location: '',
    notes: '',
  }))
  const saved = JSON.stringify(data)
  await page.goto('/#/connections')
  await page.evaluate(({ key, saved }) => localStorage.setItem(key, saved), { key, saved })
  await page.reload()
  await page.getByRole('button', { name: /Import file/ }).click()
  const dialog = page.getByRole('dialog')
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:fixture-1',
    'SUMMARY:昼の散歩',
    'DTSTART:20261228T153000',
    'DURATION:PT1H',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'fixture.ics',
    mimeType: 'text/calendar',
    buffer: Buffer.from(calendar),
  })
  await expect(dialog.getByText('1 new event')).toBeVisible()
  await button(page, 'Import').click()
  const warning = page.getByRole('alert')
  await expect(warning).toContainText(/exceeds the limit of 10,000 events/i)
  await expect(warning).toContainText(/This copy will need to be reduced before you can restore it/)
  await expect(button(page, 'Try saving again')).toBeVisible()
  const pending = page.waitForEvent('download')
  await button(page, 'Export a copy').click()
  expect(digest(await stored(page))).toBe(digest(saved))
  await button(page, 'Undo').click()
  const copy = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(copy.events).toHaveLength(10_001)
  expect(copy.events.at(-1).title).toBe('昼の散歩')
  if (await button(page, 'Try saving again').isVisible()) await button(page, 'Try saving again').click()
  await expect(warning).toHaveCount(0)
  await page.reload()
  await expect(page.locator('main')).toBeVisible()
  await expect(warning).toHaveCount(0)
  expect(digest(JSON.stringify(readBackup(await stored(page)).events))).toBe(
    digest(JSON.stringify(readBackup(saved).events)),
  )
})
