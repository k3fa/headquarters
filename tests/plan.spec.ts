import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { calendarImport } from '../src/calendarImport'
import { empty } from '../src/sample'
import type { HQEvent } from '../src/types'
import { sampleWorkspace } from './sampleWorkspace'

test.use({
  storageState: sampleWorkspace(new Date(2026, 11, 14, 10, 45)),
  timezoneId: 'America/New_York',
  locale: 'en-US',
  ...(process.env.HQ_PLAN_TEST_URL ? { baseURL: process.env.HQ_PLAN_TEST_URL } : {}),
})
test.beforeEach(async ({ page }) => {
  // Monday, 10:45 AM in New York. The sample has a meeting until 11:15 AM.
  await page.clock.setFixedTime(new Date('2026-12-14T15:45:00Z'))
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const editorField = (page: Page, name: string) => dialog(page).getByLabel(name, { exact: true })

async function assertFits(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  const layout = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    dialogOverflow: Array.from(document.querySelectorAll('dialog')).some(
      (el) => el.scrollWidth > el.clientWidth + 1,
    ),
  }))
  expect(layout.width).toBeLessThanOrEqual(layout.viewport)
  expect(layout.dialogOverflow).toBe(false)
}

test('Daily brief toggles a task in place, supports undo and carries the selected agenda date', async ({
  page,
}) => {
  await page.goto('/')
  const priorities = page.getByRole('region', { name: 'Today’s priorities' })
  const schedule = page.getByRole('region', { name: 'Schedule' })
  await expect(priorities.getByRole('checkbox')).toHaveCount(4)
  await expect(priorities).toContainText('1 of 4')
  await expect(schedule).toContainText('Now')
  const first = priorities.getByRole('checkbox').first()
  await first.click()
  await expect(first).toBeChecked()
  await expect(first).toHaveAccessibleName('Complete Finalize the Atlas launch brief')
  await expect(priorities).toContainText('2 of 4')
  await button(page, 'Undo').click()
  await expect(first).not.toBeChecked()
  await expect(priorities).toContainText('1 of 4')
  await schedule.getByRole('button', { name: 'Next day' }).click()
  await expect(schedule).toContainText('Usability session')
  await expect(schedule).not.toContainText('Now')
  await schedule.getByRole('button', { name: 'View calendar' }).click()
  await expect(page.getByRole('heading', { name: 'December 15–21, 2026' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'December 15–21, 2026' })).toBeVisible()
})

test('work plan validates a source, supports unscheduled work, status, editing, deletion and undo', async ({
  page,
}) => {
  await page.goto('/#/plan')
  await expect(page.getByRole('heading', { name: /Next 7 days/ })).toBeVisible()
  await button(page, 'Upcoming').click()
  await expect(page.getByText('Invite testers to the preview')).toBeVisible()
  await button(page, 'Task').click()
  await expect(editorField(page, 'Due date')).toHaveValue('2026-12-15')
  await button(page, 'Save').click()
  await expect(dialog(page).getByRole('alert')).toHaveText('Enter a task title.')
  await editorField(page, 'Title').fill('Send invoice')
  await editorField(page, 'Due date').fill('')
  await expect(editorField(page, 'Time')).toBeDisabled()
  await dialog(page).getByRole('combobox', { name: 'Project' }).selectOption({ label: 'Studio' })
  await editorField(page, 'High priority').check()
  await editorField(page, 'Source link').fill('unavailable')
  await button(page, 'Save').click()
  await expect(dialog(page).getByRole('alert')).toContainText('source link')
  await editorField(page, 'Source link').fill('https://example.org/context')
  await button(page, 'Save').click()
  await button(page, 'All').click()
  await expect(page.getByRole('link', { name: 'Open source for Send invoice' })).toHaveAttribute(
    'href',
    'https://example.org/context',
  )
  await page.getByRole('combobox', { name: 'Status for Send invoice' }).selectOption('Waiting')
  await button(page, 'Waiting').click()
  await page.reload()
  await expect(button(page, 'Waiting')).toHaveAttribute('aria-pressed', 'true')
  await page.getByText('Send invoice', { exact: true }).click()
  await expect(dialog(page).getByRole('combobox', { name: 'Status' })).toHaveValue('Waiting')
  await expect(editorField(page, 'High priority')).toBeChecked()
  await editorField(page, 'Title').fill('Send next invoice')
  await button(page, 'Save').click()
  await page.getByText('Send next invoice', { exact: true }).click()
  await button(page, 'Delete').click()
  await expect(page.getByText('Send next invoice', { exact: true })).toHaveCount(0)
  await button(page, 'Undo').click()
  await expect(page.getByText('Send next invoice', { exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: 'Complete Send next invoice' }).click()
  await button(page, 'Done').click()
  await expect(page.getByRole('checkbox', { name: 'Complete Send next invoice' })).toBeChecked()
})

test('linked tasks receive focus even if originally in the collapsed Completed group', async ({ page }) => {
  await page.goto('/#/plan/weekly')
  await expect(page.getByRole('button', { name: /Share weekly team notes/ })).toBeFocused()
  await button(page, 'Today').click()
  await expect(page.getByText('Send revised copy to the team')).toBeVisible()
  await expect(page.getByText('Share weekly team notes')).toHaveCount(0)
  await page.goBack()
  await expect(page.getByRole('button', { name: /Share weekly team notes/ })).toBeFocused()
})

test('event editor validates times and keeps inclusive all-day spans across reload and undo', async ({
  page,
}) => {
  await page.goto('/#/calendar')
  await button(page, 'Event').click()
  await expect(editorField(page, 'Start time')).toHaveValue('11:00')
  await expect(editorField(page, 'End time')).toHaveValue('11:30')
  await editorField(page, 'Title').fill('Winter planning')
  await editorField(page, 'End time').fill('10:59')
  await button(page, 'Save').click()
  await expect(dialog(page).getByRole('alert')).toContainText('end after')
  await editorField(page, 'All day').check()
  await editorField(page, 'Start date').fill('2026-12-30')
  await editorField(page, 'End date').fill('2027-01-01')
  await dialog(page).getByRole('combobox', { name: 'Color' }).selectOption('green')
  await button(page, 'Save').click()
  await expect(page.getByRole('button', { name: /Winter planning/ })).toHaveCount(3)
  await page.reload()
  await page
    .getByRole('button', { name: /Winter planning/ })
    .first()
    .click()
  await expect(editorField(page, 'All day')).toBeChecked()
  await expect(editorField(page, 'End date')).toHaveValue('2027-01-01')
  await button(page, 'Delete').click()
  await expect(page.getByText('Winter planning')).toHaveCount(0)
  await button(page, 'Undo').click()
  await expect(page.getByRole('button', { name: /Winter planning/ })).toHaveCount(3)
  await button(page, 'Import calendar').click()
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Import calendar')).toBeFocused()
})

test('time slots support keyboard creation, concurrent meetings, month overflow and Back', async ({
  page,
}) => {
  await page.goto('/#/calendar')
  await button(page, 'Week').click()
  const slot = page.getByRole('button', { name: /Add event on Mon, Dec 14 at 10:00 AM/ })
  await slot.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('button', { name: /Add event on Tue, Dec 15 at 10:00 AM/ })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(editorField(page, 'Start time')).toHaveValue('10:00')
  await editorField(page, 'Title').fill('Working session')
  await editorField(page, 'End time').fill('11:30')
  await button(page, 'Save').click()
  const a = await page.getByRole('button', { name: /Working session/ }).boundingBox()
  const b = await page.getByRole('button', { name: /Design review/ }).boundingBox()
  expect(a).not.toBeNull()
  expect(b).not.toBeNull()
  expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + 1)
  expect(a!.y + a!.height).toBeGreaterThan(b!.y)
  await button(page, 'Month').click()
  await page.getByRole('button', { name: /Show 2 more events on Monday/ }).click()
  await expect(button(page, 'Day')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /Working session/ })).toBeVisible()
  await page.goBack()
  await expect(button(page, 'Month')).toHaveAttribute('aria-pressed', 'true')
  await page.goForward()
  await expect(button(page, 'Day')).toHaveAttribute('aria-pressed', 'true')
})

test('empty workspace gives usable paths for adding and filtering work', async ({ page }) => {
  await page.addInitScript(
    (value) => localStorage.setItem('headquarters.workspace.v1', value),
    JSON.stringify(empty()),
  )
  await page.goto('/')
  await expect(page.getByText('No tasks for today')).toBeVisible()
  await expect(page.getByText('Your schedule is open')).toBeVisible()
  await button(page, 'Add event').click()
  await expect(editorField(page, 'Title')).toBeFocused()
  await button(page, 'Cancel').click()
  await button(page, 'View work plan').click()
  const blank = page.locator('.planning-blank')
  await expect(blank).toContainText('No tasks yet')
  for (const [filter, message] of [
    ['Today', 'No tasks for today'],
    ['Upcoming', 'No tasks in the next 7 days'],
    ['Waiting', 'No waiting tasks'],
    ['Done', 'No completed tasks'],
  ]) {
    await button(page, filter).click()
    await expect(blank).toContainText(message)
    await button(page, 'Clear filters').click()
    await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
    await expect(blank).toContainText('No tasks yet')
  }
  await button(page, 'Add task').click()
  await expect(editorField(page, 'Title')).toBeFocused()
})

for (const width of [320, 390]) {
  test(
    'mobile agenda, selected month date, forms and long content fit ' + width + ' px',
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/')
      await expect(page.getByRole('region', { name: 'Today’s priorities' })).toBeVisible()
      await assertFits(page)
      await button(page, 'View calendar').click()
      await button(page, 'Week').click()
      await expect(page.getByText('Team stand-up')).toBeVisible()
      await button(page, 'Tue 15').click()
      await expect(page.getByText('Usability session')).toBeVisible()
      await assertFits(page)
      await button(page, 'Month').click()
      await page.getByRole('button', { name: /Monday, December 14, 2026, 4 events/ }).click()
      await expect(page.getByText('Team stand-up')).toBeVisible()
      await assertFits(page)
      await button(page, 'Day').click()
      await assertFits(page)
      await button(page, 'Event').click()
      await assertFits(page)
      await button(page, 'Cancel').click()
      await button(page, 'Plan').click()
      await button(page, 'Task').click()
      await editorField(page, 'Title').fill('x'.repeat(240))
      await assertFits(page)
      await button(page, 'Save').click()
      await expect(page.getByText('x'.repeat(240))).toBeVisible()
      await assertFits(page)
    },
  )
}

test('planning views have no serious accessibility violations', async ({ page }) => {
  for (const route of ['plan', 'calendar', 'calendar/week', 'calendar/month']) {
    await page.goto('/#/' + route)
    await expect(page.locator('.planning-page')).toBeVisible()
    const { violations } = await new AxeBuilder({ page }).include('.planning-page').analyze()
    const serious = violations.filter((result) => result.impact === 'serious' || result.impact === 'critical')
    expect(
      serious.map((result) => [result.id, result.nodes.map((node) => node.target)]),
      route,
    ).toEqual([])
  }
})

test('narrow dark calendar tracks the saved day and exposes accessible selection controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(
    (value) => localStorage.setItem('headquarters.workspace.v1', value),
    JSON.stringify({ ...empty(), theme: 'dark' }),
  )
  await page.goto('/#/calendar/week/2026-12-14')
  await button(page, 'Event').click()
  await editorField(page, 'Title').fill('Check agenda')
  await editorField(page, 'Start date').fill('2026-12-16')
  await button(page, 'Save').click()
  await expect(page.getByText('Check agenda')).toBeVisible()
  for (const mode of ['Week', 'Day', 'Month']) {
    await button(page, mode).click()
    await expect(button(page, mode)).toHaveAttribute('aria-pressed', 'true')
    const { violations } = await new AxeBuilder({ page }).include('.planning-page').analyze()
    const serious = violations.filter((result) => result.impact === 'serious' || result.impact === 'critical')
    expect(
      serious.map((result) => [result.id, result.nodes.map((node) => node.target)]),
      mode,
    ).toEqual([])
  }
})

const exportedEvent: HQEvent = {
  id: 'private-record',
  uid: 'private-owner@example.org|once',
  title: 'December planning',
  date: '2026-12-14',
  time: '10:00',
  duration: 45,
  color: 'blue',
  notes: 'Private agenda',
  location: 'Room 12',
}
const calendarFixture: HQEvent[] = [
  { ...exportedEvent, id: 'overnight', date: '2026-12-13', title: 'Overnight', time: '23:30', duration: 90 },
  { ...exportedEvent, id: 'leave', title: '休暇 🪴', time: '', allDay: true, duration: 3 * 1440 },
  exportedEvent,
  { ...exportedEvent, id: 'later-week', title: 'Thursday', date: '2026-12-17' },
  { ...exportedEvent, id: 'later-month', title: 'Next week', date: '2026-12-22' },
  { ...exportedEvent, id: 'later-year', title: 'Next year', date: '2027-01-02' },
].map((event, index) => ({ ...event, uid: 'private-owner-' + index + '@example.org|once' }))

async function openExportFixture(page: Page, route: string, events = calendarFixture) {
  const data = { ...empty(), events }
  data.profile.name = 'Unrelated workspace details'
  await page.addInitScript(
    (value) => localStorage.setItem('headquarters.workspace.v1', value),
    JSON.stringify(data),
  )
  await page.goto('/#/calendar/' + route)
  await button(page, 'Export calendar').click()
  await expect(page.getByRole('dialog', { name: 'Export calendar' })).toBeVisible()
}

async function calendarDownload(page: Page, action = 'Download .ics') {
  const started = page.waitForEvent('download')
  await button(page, action).click()
  const download = await started
  const contents = await readFile(await download.path(), 'utf8')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, 'Export calendar')).toBeFocused()
  await expect(page.getByRole('status')).toContainText('Calendar download started')
  return { contents, name: download.suggestedFilename(), events: calendarImport(contents).events }
}

test('calendar files export just the chosen fields, keep full spans and round-trip without duplicates', async ({
  page,
}) => {
  await openExportFixture(page, 'day/2026-12-14')
  const saved = await page.evaluate(() => localStorage.getItem('headquarters.workspace.v1'))
  const current = dialog(page).getByRole('radio', { name: /Current view/ })
  const all = dialog(page).getByRole('radio', { name: /All events/ })
  const locations = editorField(page, 'Include locations')
  const notes = editorField(page, 'Include event notes')
  await expect(current).toBeChecked()
  await expect(current).toBeFocused()
  await expect(current).toHaveAccessibleName(/Dec 14, 2026 · 3 events/)
  await expect(all).toHaveAccessibleName(/6 events/)
  await expect(locations).toBeChecked()
  await expect(notes).not.toBeChecked()
  const first = await calendarDownload(page)
  expect(first.name).toBe('Headquarters-2026-12-14.ics')
  expect(first.events).toHaveLength(3)
  expect(first.events[0]).toMatchObject({ time: '23:30', date: '2026-12-13', duration: 90 })
  expect(first.events[1]).toMatchObject({ title: '休暇 🪴', allDay: true, duration: 4320 })
  expect(first.contents).toContain('LOCATION:Room 12')
  expect(first.contents).not.toMatch(
    /Private agenda|DESCRIPTION:|private-owner|Unrelated workspace|private-record/,
  )
  await button(page, 'Export calendar').click()
  await all.check()
  await locations.uncheck()
  await notes.check()
  await expect(dialog(page)).toContainText('This file includes event titles, dates, times, and event notes.')
  const second = await calendarDownload(page)
  expect(second.name).toBe('Headquarters-2026-12-14.ics')
  expect(second.events).toHaveLength(6)
  expect(second.contents).toContain('DESCRIPTION:Private agenda')
  expect(second.contents).not.toContain('LOCATION:')
  expect(second.events.slice(0, 3).map((e) => e.uid)).toEqual(first.events.map((e) => e.uid))
  expect(await page.evaluate(() => localStorage.getItem('headquarters.workspace.v1'))).toBe(saved)
  await button(page, 'Export calendar').click()
  await expect(current).toBeChecked()
  await expect(locations).toBeChecked()
  await expect(notes).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Export calendar')).toBeFocused()
  await button(page, 'Import calendar').click()
  await dialog(page)
    .locator('input[type=file]')
    .setInputFiles({
      name: second.name,
      mimeType: 'text/calendar',
      buffer: Buffer.from(second.contents),
    })
  await expect(dialog(page)).toContainText('0 new events')
  await expect(dialog(page)).toContainText('6 duplicates')
  await expect(dialog(page).getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
})

test('calendar export uses the full week on phones and excludes neighboring month cells', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await openExportFixture(page, 'week/2026-12-16')
  await assertFits(page)
  const current = dialog(page).getByRole('radio', { name: /Current view/ })
  await expect(current).toHaveAccessibleName(/Dec 14, 2026 – Dec 20, 2026 · 4 events/)
  const week = await calendarDownload(page)
  expect(week.name).toBe('Headquarters-2026-12-14_to_2026-12-20.ics')
  expect(week.events).toHaveLength(4)
  await expect(button(page, 'Wed 16')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Month').click()
  await button(page, 'Export calendar').click()
  await expect(current).toHaveAccessibleName(/Dec 1, 2026 – Dec 31, 2026 · 5 events/)
  const month = await calendarDownload(page)
  expect(month.events.map((event) => event.title)).not.toContain('Next year')
  await button(page, 'Schedule').click()
  await button(page, 'Export calendar').click()
  await expect(current).toHaveAccessibleName(/Dec 16, 2026 – Dec 22, 2026 · 3 events/)
  await button(page, 'Cancel').click()
  await expect(button(page, 'Export calendar')).toBeFocused()
  await assertFits(page)
})

test('empty calendar export offers event creation and never initiates a download', async ({ page }) => {
  const downloads: string[] = []
  page.on('download', (item) => downloads.push(item.suggestedFilename()))
  await openExportFixture(page, 'day/2027-01-08', [])
  await expect(dialog(page)).toContainText('No events to export yet.')
  await expect(button(page, 'Download .ics')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'Add event' }).click()
  await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible()
  await expect(editorField(page, 'Start date')).toHaveValue('2027-01-08')
  expect(downloads).toEqual([])
})

test('empty view defaults to all and an export failure preserves choices for retry', async ({ page }) => {
  await openExportFixture(page, 'day/2027-01-08')
  await expect(dialog(page).getByRole('radio', { name: /Current view/ })).toBeDisabled()
  await expect(dialog(page).getByRole('radio', { name: /All events/ })).toBeChecked()
  await editorField(page, 'Include locations').uncheck()
  await editorField(page, 'Include event notes').check()
  await page.evaluate(() => {
    const create = URL.createObjectURL
    URL.createObjectURL = function (data) {
      if (data instanceof Blob && data.type.startsWith('text/calendar')) {
        URL.createObjectURL = create
        throw new Error('Synthetic download failure')
      }
      return create.call(URL, data)
    }
  })
  await button(page, 'Download .ics').click()
  await expect(dialog(page).getByRole('alert')).toContainText('download couldn’t start')
  await expect(editorField(page, 'Include locations')).not.toBeChecked()
  await expect(editorField(page, 'Include event notes')).toBeChecked()
  const file = await calendarDownload(page, 'Retry')
  expect(file.name).toBe('Headquarters-2026-12-14.ics')
  expect(file.events).toHaveLength(6)
  expect(file.contents).not.toContain('LOCATION:')
  expect(file.contents).toContain('DESCRIPTION:Private agenda')
})

test('cancelling an in-flight calendar export prevents a later download', async ({ page }) => {
  const downloads: string[] = []
  page.on('download', (download) => downloads.push(download.suggestedFilename()))
  await openExportFixture(page, 'day/2026-12-14')
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    const gate = new Promise<void>((resolve) => {
      window.addEventListener(
        'finish-hashing',
        () => {
          crypto.subtle.digest = digest
          resolve()
        },
        { once: true },
      )
    })
    crypto.subtle.digest = async (algorithm, data) => {
      await gate
      return digest(algorithm, data)
    }
  })
  await button(page, 'Download .ics').click()
  await expect(button(page, 'Preparing…')).toBeDisabled()
  await expect(editorField(page, 'Include locations')).toBeDisabled()
  await button(page, 'Cancel').click()
  await page.evaluate(() => window.dispatchEvent(new Event('finish-hashing')))
  await button(page, 'Export calendar').click()
  await calendarDownload(page)
  expect(downloads).toEqual(['Headquarters-2026-12-14.ics'])
})

test('export controls remain accessible with a short dark phone viewport and larger text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(
    (value) => localStorage.setItem('headquarters.workspace.v1', value),
    JSON.stringify({ ...empty(), theme: 'dark', events: calendarFixture }),
  )
  await page.goto('/#/calendar')
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '20px'
  })
  await button(page, 'Export calendar').click()
  await expect(dialog(page)).toBeVisible()
  await assertFits(page)
  const { violations } = await new AxeBuilder({ page }).include('.hq-dialog').analyze()
  expect(
    violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => [v.id, v.nodes.map((node) => node.target)]),
  ).toEqual([])
  await page.keyboard.press('ArrowDown')
  await expect(dialog(page).getByRole('radio', { name: /All events/ })).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Export calendar')).toBeFocused()
})

const longName = 'Community open studio, early access and check-in for the neighborhood art workshop'
async function openCrowdedWeek(page: Page) {
  const data = empty()
  data.events = ['09:00', '09:15', '09:30'].map((time, i) => ({
    id: 'session-' + i,
    date: '2026-12-14',
    time,
    duration: 60,
    color: 'blue',
    location: '',
    notes: '',
    title: i === 0 ? longName : 'Session ' + i,
  }))
  data.events.push({
    ...data.events[0],
    id: 'night',
    title: 'Night shift',
    date: '2026-12-20',
    time: '23:30',
  })
  await page.addInitScript(
    (snapshot) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(snapshot)),
    data,
  )
  await page.goto('/#/calendar/week/2026-12-14')
  return page.getByRole('button', { name: /Community open studio/ })
}

async function expectEditorActions(page: Page, names = ['Delete', 'Cancel', 'Save']) {
  const modal = dialog(page)
  const footer = modal.locator('.planning-editor-actions')
  await expect(footer.getByRole('button')).toHaveText(names)
  // A Playwright click can scroll a clipped action into view, masking the bug.
  // Measure the actual rectangles and hit targets before clicking anything.
  expect(
    await modal.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return [...el.querySelectorAll('.planning-editor-actions button')].every((action) => {
        const rect = action.getBoundingClientRect()
        return (
          rect.top >= Math.max(0, box.top) + 4 &&
          rect.bottom <= Math.min(innerHeight, box.bottom) - 4 &&
          rect.left >= box.left + 4 &&
          rect.right <= box.right - 4 &&
          action.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 3))
        )
      })
    }),
  ).toBe(true)
  await assertFits(page)
}

for (const [width, height] of [
  [1024, 640],
  [980, 548],
  [390, 640],
  [320, 568],
]) {
  test(
    'event editor keeps actions visible during scroll and validation at ' + width + '×' + height,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const trigger = await openCrowdedWeek(page)
      await trigger.click()
      await expect(dialog(page)).toHaveAccessibleName('Edit event')
      await expectEditorActions(page)
      const fields = dialog(page).locator('.form-grid')
      await fields.evaluate((el) => (el.scrollTop = el.scrollHeight))
      expect(await fields.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
      const notes = dialog(page).getByRole('textbox', { name: 'Notes', exact: true })
      await notes.fill('Saved after scrolling')
      await expectEditorActions(page)
      await page.keyboard.press('Tab')
      await expect(button(page, 'Delete')).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(notes).toBeFocused()
      const title = dialog(page).getByRole('textbox', { name: 'Title', exact: true })
      await title.fill('')
      await button(page, 'Save').click()
      await expect(title).toBeFocused()
      await expect(dialog(page).getByRole('alert')).toHaveText('Enter an event title.')
      await expectEditorActions(page)
      await title.fill(longName)
      await button(page, 'Save').click()
      await trigger.click()
      await expect(notes).toHaveValue('Saved after scrolling')
      await button(page, 'Cancel').click()
      await button(page, 'Event').click()
      await expectEditorActions(page, ['Cancel', 'Save'])
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toHaveCount(0)
    },
  )
}

test('Week previews keep the full title and range available without changing direct event activation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 640 })
  const trigger = await openCrowdedWeek(page)
  const preview = page.locator('.planning-week-preview')
  await expect(trigger).toHaveAccessibleName(longName + ' 9:00 AM – 10:00 AM')
  await trigger.hover()
  await expect(preview).toContainText(longName)
  await expect(preview).toContainText('9:00 AM – 10:00 AM')
  await preview.hover()
  await page.waitForTimeout(220)
  await expect(preview).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  await page.mouse.move(5, 5)
  await page.locator('[data-planning-slot="8"]').focus()
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()
  await expect(preview).toContainText(longName)
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toHaveAccessibleName('Edit event')
  await expect(preview).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Space')
  await expect(dialog(page)).toHaveAccessibleName('Edit event')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  await expect(preview).toContainText('Session 1')
  await page.locator('.planning-time-grid').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(preview).toHaveCount(0)
  const last = page.getByRole('button', { name: /Night shift/ })
  await last.hover()
  await expect(preview).toContainText('Sun, Dec 20, 11:30 PM – Mon, Dec 21, 12:30 AM')
  expect(
    await preview.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return (
        box.top >= 12 &&
        box.left >= 12 &&
        box.bottom <= innerHeight - 12 &&
        box.right <= innerWidth - 12 &&
        el.clientWidth >= el.scrollWidth
      )
    }),
  ).toBe(true)
})

test.describe('touch calendar', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 640 } })
  test('one tap opens a long event without a hover step', async ({ page }) => {
    const trigger = await openCrowdedWeek(page)
    await trigger.tap()
    await expect(dialog(page)).toHaveAccessibleName('Edit event')
    await expect(dialog(page).getByText(longName, { exact: true })).toBeVisible()
    await expect(editorField(page, 'Start time')).toHaveValue('09:00')
    await expect(editorField(page, 'End time')).toHaveValue('10:00')
    await expect(page.locator('.planning-week-preview')).toHaveCount(0)
    await expectEditorActions(page)
  })
})

test('a tall scrolled Week event stays clickable under a long preview', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 })
  const data = empty()
  data.events = [
    {
      ...exportedEvent,
      title: 'Tall workshop ' + 'Sculpture, sketching and model making. '.repeat(5),
      time: '08:00',
      duration: 540,
    },
  ]
  await page.addInitScript(
    (snapshot) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(snapshot)),
    data,
  )
  await page.goto('/#/calendar/week/2026-12-14')
  const strip = page.getByRole('button', { name: /Tall workshop/ })
  await page.locator('.planning-time-grid').evaluate((el) => (el.scrollTop = 840))
  const point = await strip.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const grid = el.closest('.planning-time-grid')!.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: Math.min(r.bottom - 25, grid.bottom - 48, innerHeight - 50) }
  })
  await page.mouse.move(point.x, point.y)
  await expect(page.locator('.planning-week-preview')).toContainText('Tall workshop')
  expect(await strip.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point)).toBe(
    true,
  )
  await page.mouse.click(point.x, point.y)
  await expect(dialog(page)).toHaveAccessibleName('Edit event')
  await expectEditorActions(page)
})
