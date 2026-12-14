import { expect, test, type Page } from '@playwright/test'
import { empty } from '../src/sample'
import type { HQEvent } from '../src/types'

const fixture = empty()
const meeting: HQEvent = {
  title: '打合せ',
  date: '2026-03-08',
  time: '09:00',
  duration: 60,
  id: 'today',
  color: 'blue',
  location: '',
  notes: '',
}
fixture.events = [
  { ...meeting, id: 'all', title: 'مهرجان', time: '', allDay: true, duration: 1440 },
  { ...meeting, id: 'night', title: 'Révision', date: '2026-03-07', time: '23:30', duration: 31 },
  { ...meeting, id: 'ends', title: 'Reunión', date: '2026-03-07', time: '23:30', duration: 30 },
  meeting,
  ...Array.from({ length: 9996 }, (_, index) => ({
    ...meeting,
    id: 'old-' + index,
    date: new Date(Date.UTC(2024, 1, 1 + (index % 750))).toISOString().slice(0, 10),
  })),
]

// Count civil-date conversions instead of depending on CPU speed or timings.
const conversions = (page: Page) => page.evaluate(() => Reflect.get(window, 'calendarConversions') as number)
test.use({ timezoneId: 'America/New_York' })
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-08T12:00:00Z'))
  await page.addInitScript((raw) => {
    localStorage.setItem('headquarters.workspace.v1', raw)
    let conversions = 0
    Object.defineProperty(window, 'calendarConversions', { get: () => conversions })
    const parse = Date.parse
    Date.parse = (value) => {
      if (value.endsWith('T00:00:00Z')) conversions++
      return parse(value)
    }
  }, JSON.stringify(fixture))
})

test('a six-week month groups 10,000 events in one pass, preserving midnight and event order', async ({
  page,
}) => {
  await page.goto('/#/calendar/month/2026-03-08')
  const today = page.getByRole('button', { name: 'Sunday, March 8, 2026, 3 events', exact: true })
  await expect(today).toBeVisible()
  await expect(today.locator('..').locator('.planning-event-strip')).toHaveText([
    'مهرجان',
    'Révision',
    '打合せ',
  ])
  await expect(
    page.getByRole('button', { name: 'Saturday, March 7, 2026, 2 events', exact: true }),
  ).toBeVisible()
  expect(await conversions(page)).toBeLessThan(fixture.events.length * 3)
})

test('typing on the brief reuses the saved schedule, and advancing the date recomputes it', async ({
  page,
}) => {
  await page.goto('/')
  const schedule = page.getByRole('region', { name: 'Schedule' })
  await expect(schedule).toContainText('打合せ')
  const before = await conversions(page)
  await page.getByLabel('Ask HQ anything').pressSequentially('plan')
  expect((await conversions(page)) - before).toBeLessThan(fixture.events.length)
  await schedule.getByRole('button', { name: 'Next day' }).click()
  await expect(schedule).toContainText('Your schedule is open')
  await schedule.getByRole('button', { name: 'Previous day' }).click()
  await expect(schedule).toContainText('打合せ')
})
