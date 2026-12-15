import { expect, test, type Page } from '@playwright/test'
import { empty } from '../src/sample'

test.use({
  userAgent: 'HeadquartersMac/1',
  timezoneId: 'America/New_York',
  locale: 'en-US',
  ...(process.env.HQ_PLAN_TEST_URL ? { baseURL: process.env.HQ_PLAN_TEST_URL } : {}),
})

const workspace = 'headquarters.workspace.v1'
const fixture = {
  mailAccounts: { accounts: [{ id: 'mail', label: 'Personal mail' }] },
  calendarAccounts: { accounts: [{ id: 'calendar', label: 'Local calendar' }] },
  mailPage: {
    items: [
      {
        id: 'msg',
        title: 'Museum invitation',
        from: 'mail@example.invalid',
        at: Date.parse('2026-12-14T13:35:00Z'),
        mailbox: 'Inbox',
        text: 'Join at the west entrance.',
        unread: true,
      },
      {
        id: 'draft',
        title: 'Draft mail',
        from: 'mail@example.invalid',
        at: Date.parse('2026-12-14T13:55:00Z'),
        mailbox: 'Drafts',
        text: 'Unfinished',
        unread: true,
      },
    ],
    next: '',
  },
  calendarPage: {
    items: [
      {
        id: 'meeting',
        title: 'Design workshop',
        at: Date.parse('2026-12-14T15:00:00Z'),
        end: Date.parse('2026-12-14T16:00:00Z'),
        allDay: false,
        location: 'Library',
        calendar: 'Activities',
      },
    ],
    next: '',
  },
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const suggestions = (page: Page) => page.getByRole('region', { name: 'Today’s suggested plan' })
const before = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), workspace)

async function connected(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-14T14:00:00Z'))
  await page.addInitScript(
    ({ workspace, data, fixture }) => {
      if (!localStorage.getItem(workspace)) localStorage.setItem(workspace, JSON.stringify(data))
      const postMessage = async ({ action }: { action: keyof typeof fixture }) => fixture[action]
      Object.defineProperty(window, 'webkit', { value: { messageHandlers: { hqImport: { postMessage } } } })
    },
    { workspace, data: empty(), fixture },
  )
  await page.route('**/api/headquarters/**', (route) =>
    route.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } }),
  )
  await page.goto('/#/connections')
  await page.getByRole('button', { name: /^Connect mail and calendars/ }).click()
  await button(page, 'Find accounts').click()
  for (const service of ['Mail', 'Calendar']) {
    await page
      .getByRole('combobox', { name: service + ' account', exact: true })
      .selectOption(service.toLowerCase())
  }
  await button(page, 'Start syncing').click()
  await expect(page.getByRole('region', { name: 'Accounts' })).toContainText('2 messages')
  await expect(page.getByRole('region', { name: 'Accounts' })).toContainText('1 event')
}

test('connected data builds a private day plan, respects dismissal, and creates tasks only after review', async ({
  page,
}) => {
  await connected(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Suggested work' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Today’s priorities' })).toContainText(
    'Review Museum invitation',
  )
  await expect(page.getByRole('region', { name: 'Schedule' })).toContainText('Activities · Read only')
  await button(page, 'View work plan').click()
  const plan = suggestions(page)
  await expect(plan).toContainText('Prepare for Design workshop')
  await expect(plan).toContainText('9:00 AM – 9:15 AM')
  await expect(plan).toContainText('9:15 AM – 9:30 AM')
  await expect(plan).not.toContainText('Draft mail')
  await button(page, 'Dismiss Review Museum invitation').click()
  await expect(plan).not.toContainText('Review Museum invitation')
  await button(page, 'Undo').click()
  await expect(plan).toContainText('Review Museum invitation')
  await button(page, 'Dismiss Prepare for Design workshop').click()
  await page.reload()
  await expect(plan).toContainText('Review Museum invitation')
  await expect(plan).not.toContainText('Prepare for Design workshop')
  await button(page, 'Add task for Review Museum invitation').click()
  const editor = page.getByRole('dialog', { name: 'New task' })
  await expect(editor).toContainText(
    'Saving creates a workspace task that can be included in backups and Chat.',
  )
  await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Review Museum invitation')
  await expect(editor.getByLabel('Time', { exact: true })).toHaveValue('09:00')
  const first = await before(page)
  expect(first.tasks).toHaveLength(0)
  expect(first.events).toHaveLength(0)
  expect(JSON.stringify(first)).not.toMatch(/Museum invitation|Design workshop|west entrance|Personal mail/)
  await button(page, 'Save').click()
  await expect(plan).toContainText('No suggestions for today.')
  const saved = await before(page)
  expect(saved.tasks).toHaveLength(1)
  expect(saved.tasks[0]).toMatchObject({ title: 'Review Museum invitation', time: '09:00', notes: '' })
  expect(JSON.stringify(saved)).not.toMatch(/Design workshop|west entrance|Personal mail/)
  await button(page, 'Upcoming').click()
  await expect(plan).toHaveCount(0)
})

test('every calendar view opens synced events read-only and the workspace export remains local', async ({
  page,
}) => {
  await connected(page)
  await page.goto('/#/calendar')
  for (const name of ['Schedule', 'Day', 'Week', 'Month']) {
    await button(page, name).click()
    const row = page.getByRole('button', { name: /Design workshop.*Activities · Read only/ })
    await expect(row).toHaveCount(1)
    if (name === 'Week') {
      await row.hover()
      const preview = page.locator('.planning-week-preview')
      await expect(preview).toContainText('Design workshop')
      await expect(preview).toContainText('10:00 AM – 11:00 AM')
      await expect(preview).toContainText('Activities · Read only')
    }
    await row.click()
    await expect(page.locator('.planning-week-preview')).toHaveCount(0)
    await expect(page.getByRole('dialog')).toContainText('Design workshop')
    await expect(page.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0)
    await page.keyboard.press('Escape')
  }
  await button(page, 'Export calendar').click()
  await expect(page.getByRole('dialog')).toContainText('No events to export yet.')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 780 })
  await page.goto('/#/plan')
  await expect(suggestions(page)).toContainText('Review Museum invitation')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
