import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readBackup } from '../src/validation'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace(), timezoneId: 'UTC' })

const day = (date: Date) => date.toISOString().slice(0, 10)
const compact = (text: string) => text.replaceAll('-', '')
const nextDay = (date: Date, delta: number) => day(new Date(+date + delta * 86400000))

async function review(page: Page, ...items: string[]) {
  await page.goto('/#/connections')
  await page.getByRole('button', { name: /Import file/ }).click()
  const dialog = page.getByRole('dialog')
  const calendar = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...items, 'END:VCALENDAR'].join('\r\n')
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'series.ics',
    mimeType: 'text/calendar',
    buffer: Buffer.from(calendar),
  })
  await expect(dialog.getByText(/new event/)).toBeVisible()
  return dialog
}

function entry(...lines: string[]) {
  return ['BEGIN:VEVENT', 'UID:series', ...lines, 'END:VEVENT'].join('\r\n')
}

test('a cancelled instance without DTSTART leaves the rest of the series intact', async ({ page }) => {
  const start = new Date()
  const date = (i: number) => compact(nextDay(start, i))
  const dialog = await review(
    page,
    entry('SUMMARY:Orchard', 'DTSTART:' + date(0) + 'T103000Z', 'DURATION:PT45M', 'RRULE:FREQ=DAILY;COUNT=4'),
    entry('RECURRENCE-ID:' + date(1) + 'T103000Z', 'STATUS:CANCELLED'),
  )
  expect(await dialog.locator('li').allTextContents()).toEqual(
    [0, 2, 3].map((i) => nextDay(start, i) + ' 10:30 · Orchard'),
  )
  await expect(dialog).toContainText('1 skipped')
})

// Exercise an actual clock change within the moving import window without mocking
// the web worker. Sydney changes on the first Sunday of April and October.
function sydneyChange() {
  const today = new Date()
  for (const year of [today.getUTCFullYear(), today.getUTCFullYear() + 1]) {
    for (const month of [3, 9]) {
      const date = new Date(Date.UTC(year, month, 1))
      date.setUTCDate(1 + ((7 - date.getUTCDay()) % 7))
      const distance = (+date - Date.parse(day(today))) / 86400000
      if (distance >= -11 && distance <= 178) return { date, forward: month === 9 }
    }
  }
  throw new Error('No Sydney clock change in import window')
}

test('UTC moves and exclusions across a Sydney clock change survive import, reload and backup', async ({
  page,
}) => {
  const { date, forward } = sydneyChange()
  const local = (i: number) => compact(nextDay(date, i)) + 'T120000'
  const utcHour = (i: number) => ((i < 0 ? forward : !forward) ? '02' : '01')
  const utc = (i: number) => compact(nextDay(date, i)) + 'T' + utcHour(i) + '0000Z'
  const items = [
    entry(
      'SUMMARY:Rehearsal',
      'DTSTART;TZID=Australia/Sydney:' + local(-2),
      'DURATION:PT45M',
      'RRULE:FREQ=DAILY;COUNT=5',
      'EXDATE:' + utc(-1),
    ),
    entry(
      'RECURRENCE-ID:' + utc(1),
      'DTSTART:' + compact(nextDay(date, 1)) + 'T060000Z',
      'DURATION:PT30M',
      'SUMMARY:Moved',
    ),
  ]
  const dialog = await review(page, ...items)
  const expected = [-2, 0, 1, 2].map((i) => ({
    date: nextDay(date, i),
    time: (i === 1 ? '06' : utcHour(i)) + ':00',
    title: i === 1 ? 'Moved' : 'Rehearsal',
    duration: i === 1 ? 30 : 45,
    uid: 'series|' + nextDay(date, i) + 'T12:00:00',
  }))
  expect(await dialog.locator('li').allTextContents()).toEqual(
    expected.map((e) => e.date + ' ' + e.time + ' · ' + e.title),
  )
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Export backup' }).click()
  await dialog.getByRole('radio', { name: /Plain JSON/ }).check()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download backup' }).click()
  const data = readBackup(await readFile(await (await download).path(), 'utf8'))
  expect(data.events.filter((e) => e.uid?.startsWith('series|'))).toMatchObject(expected)
  const again = await review(page, ...items)
  await expect(again).toContainText('0 new events')
  await expect(again).toContainText('4 duplicates')
})
