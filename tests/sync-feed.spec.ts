import { test, expect, type Page } from '@playwright/test'
import { empty } from '../src/sample'

test.use({ userAgent: 'HeadquartersMac/1', timezoneId: 'America/Denver' })
const now = new Date('2026-12-14T16:00:00Z')
const key = 'headquarters.workspace.v1'
const action = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })
const mail = (title: string, mailbox = 'Inbox') => ({
  id: title,
  title,
  from: 'An Example',
  unread: true,
  text: 'Library desk 734',
  mailbox,
  at: +now - 30000,
})

async function sync(page: Page) {
  await page.clock.setFixedTime(now)
  const data = empty()
  data.posts.push({
    id: 'local',
    title: 'A note I wrote',
    body: '',
    source: 'Personal',
    category: 'Personal',
    url: '',
    read: false,
    saved: true,
    created: new Date(+now - 90000).toISOString(),
    hidden: false,
    comments: [],
  })
  await page.addInitScript(
    ({ data, key, fixture }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
      Object.defineProperty(window, 'webkit', {
        value: {
          messageHandlers: {
            hqImport: {
              postMessage: async ({ action }: { action: string }) => fixture[action as keyof typeof fixture],
            },
          },
        },
      })
    },
    {
      data,
      key,
      fixture: {
        mailAccounts: { accounts: [{ id: 'mail', label: 'Archive account' }] },
        calendarAccounts: { accounts: [{ id: 'calendar', label: 'Events account' }] },
        mailPage: { items: [mail('Review the invitation'), mail('Hidden advertisement', 'Junk')], next: '' },
        calendarPage: {
          items: [
            {
              id: 'museum',
              title: 'Open house',
              at: +now + 3600000,
              end: +now + 7200000,
              allDay: false,
              calendar: 'Visits',
              location: 'Museum',
            },
          ],
          next: '',
        },
        driveFolder: { id: 'folder', label: 'Shared files' },
        drivePage: {
          items: [{ id: 'doc', title: 'Workshop.pdf', at: +now - 180000, folder: 'Posters' }],
          next: '',
        },
      },
    },
  )
  await page.route('**/api/headquarters/**', (r) =>
    r.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } }),
  )
  await page.goto('/#/connections')
  await action(page, /^Connect mail and calendars/).click()
  await action(page, 'Find accounts').click()
  for (const service of ['Mail', 'Calendar'])
    await page
      .getByRole('combobox', { name: service + ' account', exact: true })
      .selectOption(service.toLowerCase())
  await action(page, 'Start syncing').click()
  await page.getByText('Add account or folder').click()
  await action(page, /^Connect a Drive folder/).click()
  await action(page, 'Choose folder…').click()
  await action(page, 'Start syncing').click()
  await expect(page.getByRole('region', { name: 'Accounts' })).toContainText('1 file')
}

test('For you, Latest, Saved and source filters separate account items from editable posts', async ({
  page,
}) => {
  await sync(page)
  await page.goto('/#/feed')
  const accounts = page.getByRole('region', { name: 'From your accounts' })
  await expect(accounts).toContainText('Open house')
  await expect(accounts).toContainText('Review the invitation')
  await expect(accounts).toContainText('Workshop.pdf')
  await expect(accounts).not.toContainText('Hidden advertisement')
  await expect(accounts).not.toContainText('Library desk')
  await action(page, 'Latest').click()
  await expect(page.locator('.feed-entry .feed-title')).toHaveText([
    'Review the invitation',
    'A note I wrote',
    'Workshop.pdf',
  ])
  await action(page, 'Saved').click()
  await expect(page.locator('.feed-entry .feed-title')).toHaveText(['A note I wrote'])
  await action(page, 'For you').click()
  await page.getByLabel('Source or visibility').selectOption({ label: 'Shared files · Drive' })
  await expect(page.locator('.feed-entry .feed-title')).toHaveText(['Workshop.pdf'])
  await action(page, 'Clear filters').click()
  await page.getByLabel('Search feed').fill('Library desk')
  await expect(page.locator('.feed-entry .feed-title')).toHaveText(['Review the invitation'])
  await action(page, 'Review the invitation').click()
  await expect(page.getByRole('dialog')).toContainText('Library desk 734')
  await page.keyboard.press('Escape')
  const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key)
  expect(saved.posts).toHaveLength(1)
  expect(JSON.stringify(saved)).not.toContain('Library desk')
})

test('Brief and global search open the matching local read-only item', async ({ page }) => {
  await sync(page)
  await page.goto('/')
  const feed = page.getByRole('region', { name: 'From your feed' })
  await expect(feed).toContainText('Open house')
  await expect(feed).toContainText('Review the invitation')
  await expect(feed).toContainText('A note I wrote')
  await action(page, 'Search Headquarters').click()
  await page.getByRole('combobox', { name: 'Search Headquarters' }).fill('734')
  await page.getByRole('option', { name: /Review the invitation/ }).click()
  await expect(page.getByRole('dialog')).toContainText('Library desk 734')
  await expect(page.getByRole('dialog')).toContainText('Read only')
  expect(page.url()).not.toContain('734')
})
