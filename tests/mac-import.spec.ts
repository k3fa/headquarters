import { expect, test, type Page } from '@playwright/test'
import { empty } from '../src/sample'
import type { Data } from '../src/types'
import { addDays, dateKey } from '../src/utils'

test.use({ userAgent: 'HeadquartersMac/1' })

const key = 'headquarters.workspace.v1'
const workspace = (page: Page): Promise<Data> =>
  page.evaluate((id) => JSON.parse(localStorage.getItem(id)!), key)
const storage = (page: Page) => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
const dialog = (page: Page) => page.getByRole('dialog')
const action = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true })
const calendar = (page: Page) => page.getByRole('button', { name: /^Connect Apple Calendar/ })
const mail = (page: Page) => page.getByRole('button', { name: /^Connect Apple Mail/ })
const calendars = [
  { id: 'a'.repeat(64), title: 'Trips', source: 'Local fixture' },
  { id: 'b'.repeat(64), title: 'Trips', source: 'Second fixture' },
]
const events = [
  {
    id: '1'.repeat(64),
    title: 'Forest walk',
    date: addDays(dateKey(), 1),
    time: '09:00',
    duration: 75,
    location: 'Trailhead',
    allDay: false,
  },
  {
    id: '2'.repeat(64),
    title: 'Garden festival',
    date: addDays(dateKey(), 2),
    time: '',
    duration: 2880,
    location: '',
    allDay: true,
  },
]
const messages = [
  {
    id: 'opaque-id-42@example.invalid',
    subject: 'Museum passes',
    from: 'Fixture <sender@example.invalid>',
    received: 'December 8, 2026',
    text: 'Collect at the north entrance.',
  },
  {
    id: 'opaque-id-43@example.invalid',
    subject: 'Do not save this',
    from: 'other@example.invalid',
    received: 'December 9, 2026',
    text: 'Unselected body',
  },
]

type Request = { action: 'calendars' | 'mail' } | { action: 'events'; calendarId: string }
function reply(request: Request) {
  if (request.action === 'calendars') return { calendars }
  if (request.action === 'events') return { events, truncated: false }
  return { messages, truncated: false }
}

// Replace only the native boundary. The app still needs to request a preview,
// validate it, receive explicit selections, and persist through the normal store.
async function open(page: Page, start = 'connections', read: (request: Request) => unknown = reply) {
  const calls: Request[] = []
  const unexpected: string[] = []
  const data = empty()
  if (start === 'setup') data.setupStep = 'data'
  await page.exposeFunction('fixtureRead', (request: Request) => {
    calls.push(request)
    return read(request)
  })
  await page.addInitScript(
    ({ key, data }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
      const postMessage = (request: Request) =>
        (window as Window & { fixtureRead: (request: Request) => Promise<unknown> }).fixtureRead(request)
      Object.defineProperty(window, 'webkit', { value: { messageHandlers: { hqImport: { postMessage } } } })
    },
    { key, data },
  )
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === 'http://127.0.0.1:4317') {
      if (url.pathname === '/api/headquarters/status' && req.postData() === '{}')
        return route.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } })
      if (req.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue()
    }
    unexpected.push(url.pathname)
    return route.abort()
  })
  await page.goto(start === 'setup' ? '/' : '/#/' + start)
  return { calls, unexpected }
}

test('Apple Calendar reads one chosen calendar and saves only reviewed events during setup', async ({
  page,
}) => {
  const { calls, unexpected } = await open(page, 'setup')
  await calendar(page).click()
  await expect(action(page, 'Show calendars')).toBeVisible()
  expect(calls).toEqual([])
  await action(page, 'Show calendars').click()
  const picker = dialog(page).getByRole('combobox')
  await expect(picker).toBeFocused()
  await expect(picker).toContainText('Second fixture')
  expect(calls).toEqual([{ action: 'calendars' }])
  await picker.selectOption(calendars[1].id)
  await expect(dialog(page)).toContainText('2 new')
  expect(calls).toEqual([{ action: 'calendars' }, { action: 'events', calendarId: calendars[1].id }])
  const all = dialog(page).getByRole('checkbox', { name: /Select all/ })
  await expect(all).not.toBeChecked()
  await all.check()
  await dialog(page)
    .getByRole('checkbox', { name: /Forest walk/ })
    .uncheck()
  await expect(all).toBeChecked({ indeterminate: true })
  expect(await storage(page)).not.toMatch(/Forest walk|Garden festival|Second fixture/)
  await action(page, 'Import 1 event').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Bring in your information' })).toBeVisible()
  const saved = await workspace(page)
  expect(saved.setupStep).toBe('data')
  expect(saved.events).toEqual([expect.objectContaining({ ...events[1], id: expect.any(String) })])
  expect(await storage(page)).not.toMatch(/Forest walk|Second fixture/)
  await page.reload()
  await expect(calendar(page)).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(await workspace(page)).toEqual(saved)
  expect(unexpected).toEqual([])
})

test('Apple Mail keeps unchecked messages and raw source IDs out of storage and protects edited notes', async ({
  page,
}) => {
  const { calls, unexpected } = await open(page)
  await mail(page).click()
  await expect(action(page, 'Preview selected messages')).toBeVisible()
  expect(calls).toEqual([])
  await action(page, 'Preview selected messages').click()
  const chosen = dialog(page).getByRole('checkbox', { name: /Museum passes/ })
  await expect(chosen).not.toBeChecked()
  await dialog(page).getByText('Show excerpt', { exact: true }).first().click()
  await expect(dialog(page).getByText(/Collect at the north entrance/)).toBeVisible()
  await chosen.check()
  expect(await storage(page)).not.toMatch(/Museum passes|north entrance|example.invalid/)
  await action(page, 'Save 1 note').click()
  await expect(page.getByRole('heading', { name: 'Notes and files' })).toBeVisible()
  const saved = await workspace(page)
  expect(saved.notes).toHaveLength(1)
  expect(saved.notes[0].text).toContain(messages[0].text)
  expect(saved.posts).toEqual([])
  expect(saved.chats).toEqual([])
  expect(await storage(page)).not.toMatch(/opaque-id|Do not save this|Unselected body|other@example.invalid/)
  await page.getByRole('button', { name: /Museum passes/ }).click()
  await dialog(page).getByRole('textbox', { name: 'Note', exact: true }).fill('Locally edited')
  await action(page, 'Save note').click()
  await page.goto('/#/connections')
  await mail(page).click()
  await action(page, 'Preview selected messages').click()
  await expect(dialog(page)).toContainText('1 new · 1 already imported')
  await expect(chosen).toHaveCount(0)
  await action(page, 'Cancel').click()
  expect((await workspace(page)).notes).toEqual([expect.objectContaining({ text: 'Locally edited' })])
  expect(calls).toEqual([{ action: 'mail' }, { action: 'mail' }])
  expect(unexpected).toEqual([])
})

test('Calendar toolbar denial permits retry, and a failed refresh invalidates the selected events', async ({
  page,
}) => {
  let denied = true
  let refresh = false
  const { calls, unexpected } = await open(page, 'calendar', (request) => {
    if (denied) throw new Error('denied')
    if (refresh) throw new Error('unavailable')
    return reply(request)
  })
  await page.getByRole('button', { name: 'Import calendar', exact: true }).click()
  await action(page, 'Show calendars').click()
  await expect(dialog(page).getByRole('alert')).toContainText('Calendars')
  denied = false
  await action(page, 'Retry').click()
  await dialog(page).getByRole('combobox').selectOption(calendars[0].id)
  await dialog(page)
    .getByRole('checkbox', { name: /Forest walk/ })
    .check()
  await expect(action(page, 'Import 1 event')).toBeEnabled()
  refresh = true
  await action(page, 'Refresh preview').click()
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  await expect(dialog(page)).not.toContainText('Forest walk')
  await expect(action(page, 'Import 1 event')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  expect(calls.map((r) => r.action)).toEqual(['calendars', 'calendars', 'events', 'events'])
  expect(await workspace(page)).toEqual(empty())
  expect(unexpected).toEqual([])
})

test('Mail denial, retry and cancel never commit the preview or carry a selection into another read', async ({
  page,
}) => {
  let denied = true
  const { calls, unexpected } = await open(page, 'connections', (request) => {
    if (denied) throw new Error('denied')
    return reply(request)
  })
  await mail(page).click()
  await action(page, 'Preview selected messages').click()
  await expect(dialog(page).getByRole('alert')).toContainText('Automation')
  denied = false
  await action(page, 'Retry').click()
  const chosen = dialog(page).getByRole('checkbox', { name: /Museum passes/ })
  await chosen.check()
  await action(page, 'Cancel').click()
  await expect(mail(page)).toBeFocused()
  await mail(page).click()
  await expect(action(page, 'Preview selected messages')).toBeVisible()
  await expect(dialog(page)).not.toContainText('Museum passes')
  expect(calls).toHaveLength(2)
  await action(page, 'Preview selected messages').click()
  await expect(chosen).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  expect(await storage(page)).not.toMatch(/Museum passes|north entrance|example.invalid/)
  expect(await workspace(page)).toEqual(empty())
  expect(unexpected).toEqual([])
})
