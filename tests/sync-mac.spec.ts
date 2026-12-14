import { expect, test, type Page } from '@playwright/test'
import { empty } from '../src/sample'

test.use({ userAgent: 'HeadquartersMac/1' })
type Request = { action: string; accountId?: string; cursor?: string }
const key = 'headquarters.workspace.v1'
const mail = { id: 'a'.repeat(64), label: 'Meadow inbox' }
const calendar = { id: 'b'.repeat(64), label: 'Meadow schedule' }
const folder = { id: 'c'.repeat(64), label: 'Meadow files' }
const other = { id: 'd'.repeat(64), label: 'Separate account' }
const message = (n: number) => ({
  id: 'm' + n,
  at: Date.now() - n * 60000,
  title: 'Garden newsletter ' + n,
  from: 'example@example.invalid',
  mailbox: n > 20 ? 'Archive' : 'Inbox',
  text: n === 42 ? 'Le café de la gare' : 'News and notes',
  unread: true,
})
const appointment = {
  id: 'event',
  title: 'Plant exchange',
  at: Date.now(),
  end: Date.now() + 3600000,
  allDay: false,
  calendar: 'Community',
  location: 'Park',
}
const file = { id: 'leaf', title: 'Garden map.png', at: Date.now(), folder: 'Meadow files/Maps' }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const row = (page: Page, name: string) =>
  page.getByRole('region', { name: 'Accounts' }).getByRole('button').filter({ hasText: name })
const select = (page: Page, name: string) => dialog(page).getByRole('combobox', { name, exact: true })
const finish = (items: unknown[] = []) => ({ items, next: '' })
const fail = (code: string) => ({ error: code })

// Replace only native Apple events and the companion health check. Account
// selection, scheduling, IndexedDB and rendering use production paths.
async function app(page: Page, reply: (request: Request) => unknown, setup = false) {
  const calls: Request[] = []
  const unexpected: string[] = []
  const data = empty()
  if (setup) data.setupStep = 'data'
  await page.exposeFunction('nativeAccountRead', async (request: Request) => {
    calls.push(request)
    const result = await reply(request)
    if (result !== undefined) return result
    switch (request.action) {
      case 'internetAccounts':
        return { opened: true }
      case 'mailAccounts':
        return { accounts: [other, mail] }
      case 'calendarAccounts':
        return { accounts: [other, calendar] }
      case 'driveFolder':
        return folder
      case 'forgetFolder':
        return { forgotten: true }
      case 'drivePage':
        return finish([file])
      case 'mailPage':
        return finish([message(1)])
      case 'calendarPage':
        return finish([appointment])
      case 'updateInfo':
        return { version: '0.5.0', build: '500', arch: 'arm64', releases: true }
      default:
        unexpected.push(request.action)
        return fail('invalid')
    }
  })
  await page.addInitScript(
    ({ data, key }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
      async function postMessage(request: Request) {
        const result = await (
          window as Window & { nativeAccountRead: (req: Request) => Promise<{ error?: string }> }
        ).nativeAccountRead(request)
        if (result.error) throw Error(result.error)
        return result
      }
      Object.defineProperty(window, 'webkit', { value: { messageHandlers: { hqImport: { postMessage } } } })
    },
    { data, key },
  )
  await page.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.hostname === '127.0.0.1') {
      if (url.pathname === '/api/headquarters/status' && request.postData() === '{}')
        return route.fulfill({
          json: { service: 'headquarters-v1', status: 'signed-out', accounts: [], sourceProviders: [] },
        })
      if (request.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue()
    }
    unexpected.push(url.pathname)
    return route.abort()
  })
  page.on('pageerror', (e) => unexpected.push(e.message))
  await page.goto(setup ? '/' : '/#/connections')
  return { calls, unexpected, pages: () => calls.filter((r) => r.action.endsWith('Page')) }
}

async function discover(page: Page) {
  await row(page, 'Connect mail and calendars').click()
  await button(page, 'Find accounts').click()
  await expect(button(page, 'Refresh accounts')).toBeEnabled()
}
async function connectMail(page: Page) {
  await discover(page)
  await select(page, 'Mail account').selectOption(mail.id)
  await button(page, 'Start syncing').click()
}
async function chooseFolder(page: Page) {
  await row(page, 'Connect a Drive folder').click()
  await button(page, 'Choose folder…').click()
  await expect(button(page, 'Start syncing')).toBeEnabled()
}
async function disconnect(page: Page) {
  await button(page, 'Disconnect…').click()
  await button(page, 'Disconnect and remove').click()
  await expect(dialog(page)).toHaveCount(0)
}

test('setup discovers both lists, retries just the denied service and never reads an unselected account', async ({
  page,
}) => {
  let attempts = 0
  const { calls, pages, unexpected } = await app(
    page,
    (r) => (r.action === 'mailAccounts' && ++attempts === 1 ? fail('denied') : undefined),
    true,
  )
  await row(page, 'Connect mail and calendars').click()
  expect(calls).toEqual([])
  await button(page, 'Open Internet Accounts').click()
  await button(page, 'Find accounts').click()
  await expect(dialog(page).getByRole('alert')).toContainText('Automation')
  await expect(button(page, 'Start syncing')).toBeDisabled()
  await select(page, 'Calendar account').selectOption(calendar.id)
  await button(page, 'Retry Mail').click()
  await expect(select(page, 'Mail account')).toHaveValue('')
  await expect(select(page, 'Calendar account')).toHaveValue(calendar.id)
  expect(calls.map((r) => r.action)).toEqual([
    'internetAccounts',
    'mailAccounts',
    'calendarAccounts',
    'mailAccounts',
  ])
  await button(page, 'Start syncing').click()
  await expect(row(page, calendar.label)).toContainText('1 event')
  expect(pages()).toEqual([{ action: 'calendarPage', accountId: calendar.id, cursor: '' }])
  expect(unexpected).toEqual([])
})

test('all mailbox pages are searchable, and the next completed pass replaces changed and deleted messages', async ({
  page,
}) => {
  let refresh = false
  const { pages, unexpected } = await app(page, (r) => {
    if (r.action !== 'mailPage') return
    if (refresh) return finish([{ ...message(42), text: 'Different body', title: 'Revised dispatch' }])
    return r.cursor
      ? finish([message(39), message(40), message(41), message(42)])
      : { items: Array.from({ length: 40 }, (_, i) => message(i)), next: 'more' }
  })
  await connectMail(page)
  await expect(row(page, mail.label)).toContainText('43 messages')
  expect(pages()).toEqual(['', 'more'].map((cursor) => ({ action: 'mailPage', accountId: mail.id, cursor })))
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /Meadow|Garden newsletter|gare|example.invalid/,
  )
  await button(page, 'Browse synced items').click()
  await button(page, 'Show more').click()
  const letters = dialog(page).getByRole('button', { name: /Garden newsletter/ })
  await expect(letters).toHaveCount(43)
  await expect(letters.nth(40)).toBeFocused()
  const search = page.getByRole('searchbox', { name: 'Search synced items' })
  await search.fill('CAFÉ')
  const match = dialog(page).getByRole('button', { name: /Garden newsletter 42/ })
  await expect(letters).toHaveCount(1)
  await match.click()
  await expect(dialog(page)).toContainText('de la gare')
  await button(page, 'Back').click()
  await expect(match).toBeFocused()
  await expect(search).toHaveValue('CAFÉ')
  await page.keyboard.press('Escape')
  refresh = true
  await row(page, mail.label).click()
  await button(page, 'Sync now').click()
  await expect(dialog(page)).toContainText('1 message')
  await page.keyboard.press('Escape')
  await button(page, 'Browse synced items').click()
  await dialog(page)
    .getByRole('button', { name: /Revised dispatch/ })
    .click()
  await expect(dialog(page)).toContainText('Different body')
  await button(page, 'Back').click()
  await search.fill('gare')
  await expect(dialog(page)).toContainText('No results')
  expect(unexpected).toEqual([])
})

test('a rejected cursor restarts the source without retaining abandoned pages', async ({ page }) => {
  let index = 0
  const { pages, unexpected } = await app(page, (r) => {
    if (r.action !== 'mailPage') return
    if (++index === 1) return { items: [message(1)], next: 'outdated' }
    if (index === 2) return fail('staleCursor')
    return finish([message(2)])
  })
  await connectMail(page)
  await expect(row(page, mail.label)).toContainText('Updated', { timeout: 16000 })
  expect(pages().map((r) => r.cursor)).toEqual(['', 'outdated', ''])
  await button(page, 'Browse synced items').click()
  await expect(dialog(page)).toContainText('Garden newsletter 2')
  await expect(dialog(page)).not.toContainText('Garden newsletter 1')
  expect(unexpected).toEqual([])
})

test('paused mail stays available across restarts and resumes automatically on its next interval', async ({
  page,
}) => {
  let index = 0
  const { pages, unexpected } = await app(page, (r) =>
    r.action === 'mailPage' ? finish(Array.from({ length: ++index }, (_, i) => message(i))) : undefined,
  )
  await connectMail(page)
  await expect(row(page, mail.label)).toContainText('1 message')
  await row(page, mail.label).click()
  await button(page, 'Pause').click()
  await expect(button(page, 'Resume')).toBeVisible()
  await page.reload()
  await expect(row(page, mail.label)).toContainText('Paused')
  await button(page, 'Browse synced items').click()
  await expect(dialog(page)).toContainText('Garden newsletter 0')
  await page.keyboard.press('Escape')
  expect(pages()).toHaveLength(1)
  await row(page, mail.label).click()
  await button(page, 'Resume').click()
  await expect(dialog(page)).toContainText('2 messages')
  await page.keyboard.press('Escape')
  await page.clock.setFixedTime(new Date(Date.now() + 16 * 60000))
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(row(page, mail.label)).toContainText('3 messages')
  expect(pages()).toHaveLength(3)
  expect(unexpected).toEqual([])
})

test('a late page cannot restore disconnected mail or block another calendar', async ({ page }) => {
  const gate = Promise.withResolvers<void>()
  const { pages, unexpected } = await app(page, async (r) => {
    if (r.action !== 'mailPage') return
    await gate.promise
    return finish([message(19)])
  })
  await discover(page)
  await select(page, 'Mail account').selectOption(mail.id)
  await select(page, 'Calendar account').selectOption(calendar.id)
  await button(page, 'Start syncing').click()
  await expect.poll(() => pages().some((r) => r.action === 'mailPage')).toBe(true)
  await row(page, mail.label).click()
  try {
    await disconnect(page)
  } finally {
    gate.resolve()
  }
  await expect(row(page, calendar.label)).toContainText('1 event')
  await button(page, 'Browse synced items').click()
  await expect(dialog(page)).toContainText('Plant exchange')
  await expect(dialog(page)).not.toContainText('Garden newsletter')
  await page.reload()
  await expect(row(page, calendar.label)).toContainText('1 event')
  await expect(row(page, mail.label)).toHaveCount(0)
  expect(pages().filter((r) => r.action === 'mailPage')).toHaveLength(1)
  expect(unexpected).toEqual([])
})

test('folder permission is released on cancel and disconnect, and denied access is retryable', async ({
  page,
}) => {
  let access = false
  const { calls, pages, unexpected } = await app(page, (r) =>
    r.action === 'drivePage' && !access ? fail('denied') : undefined,
  )
  const forgotten = () => calls.filter((r) => r.action === 'forgetFolder')
  await chooseFolder(page)
  await button(page, 'Cancel').click()
  await expect.poll(forgotten).toEqual([{ action: 'forgetFolder', accountId: folder.id }])
  expect(pages()).toEqual([])
  await chooseFolder(page)
  await button(page, 'Start syncing').click()
  await expect(row(page, folder.label)).toContainText('Couldn’t refresh')
  await row(page, folder.label).click()
  await expect(dialog(page).getByRole('alert')).toContainText('Files and Folders')
  access = true
  await button(page, 'Retry').click()
  await expect(dialog(page)).toContainText('1 file')
  await page.keyboard.press('Escape')
  await button(page, 'Browse synced items').click()
  await expect(dialog(page)).toContainText(file.title)
  await expect(dialog(page)).toContainText(file.folder)
  await page.keyboard.press('Escape')
  await row(page, folder.label).click()
  await disconnect(page)
  expect(forgotten()).toHaveLength(2)
  expect(pages()).toEqual(Array(2).fill({ action: 'drivePage', accountId: folder.id, cursor: '' }))
  await page.reload()
  await expect(row(page, 'Connect a Drive folder')).toBeVisible()
  await expect(button(page, 'Browse synced items')).toHaveCount(0)
  expect(unexpected).toEqual([])
})

// Inspect the isolated cache, not just the absence of account rows.
async function cacheSizes(page: Page) {
  return page.evaluate(async () => {
    return new Promise<number[]>((resolve, reject) => {
      const opened = indexedDB.open('headquarters.synced-items.v1')
      opened.onerror = () => reject(opened.error)
      opened.onsuccess = () => {
        const db = opened.result
        const names = ['sources', 'items', 'bodies']
        const tx = db.transaction(names, 'readonly')
        const counts = names.map((name) => tx.objectStore(name).count())
        tx.oncomplete = () => {
          db.close()
          resolve(counts.map((r) => r.result))
        }
        tx.onabort = () => {
          db.close()
          reject(tx.error)
        }
      }
    })
  })
}

for (const mode of ['Clear workspace', 'Restore backup']) {
  test(mode + ' erases the account cache and no old source reappears at next launch', async ({ page }) => {
    const { pages, unexpected } = await app(page, () => undefined)
    await connectMail(page)
    await expect(row(page, mail.label)).toContainText('1 message')
    expect(await cacheSizes(page)).toEqual([1, 1, 1])
    await button(page, 'Settings').click()
    await button(page, mode).click()
    if (mode === 'Restore backup') {
      await page.locator('input[type=file]').setInputFiles({
        name: 'backup.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(empty())),
      })
      await dialog(page).getByRole('checkbox').check()
    }
    await dialog(page).getByRole('button', { name: mode, exact: true }).click()
    await expect.poll(() => cacheSizes(page)).toEqual([0, 0, 0])
    await page.goto('/#/connections')
    await page.reload()
    await expect(row(page, 'Connect mail and calendars')).toBeVisible()
    await expect(button(page, 'Browse synced items')).toHaveCount(0)
    expect(pages()).toHaveLength(1)
    expect(unexpected).toEqual([])
  })
}

test('Queued sync starts promptly after a blocking dialog finishes closing', async ({ page }) => {
  const { pages, unexpected } = await app(page, () => undefined)
  await discover(page)
  await select(page, 'Mail account').selectOption(mail.id)
  await page.evaluate(() => {
    const pending = document.createElement('dialog')
    pending.open = true
    pending.dataset.blocking = 'true'
    pending.hidden = true
    document.body.append(pending)
  })
  await button(page, 'Start syncing').click()
  await expect(row(page, mail.label)).toBeVisible()
  await page.waitForTimeout(450)
  expect(pages()).toEqual([])
  await page.evaluate(() => document.querySelector('dialog[hidden][data-blocking]')?.remove())
  await expect(row(page, mail.label)).toContainText('1 message')
  expect(pages()).toHaveLength(1)
  expect(unexpected).toEqual([])
})
