import { expect, test as base, type Page } from '@playwright/test'
import { empty } from '../src/sample'

type Request =
  | { action: 'updateInfo' | 'releases' | 'downloadUpdate' | 'cancelUpdate' }
  | { action: 'installUpdate'; version: string }
type Updater = {
  calls: Request[]
  info: { version: string; build: string; arch: string; releases: boolean; autoUpdate: boolean }
  open: () => unknown
  download: () => unknown
  install: () => unknown
}
const metadata = { action: 'updateInfo' }
const download = { action: 'downloadUpdate' }
const cancel = { action: 'cancelUpdate' }
const install = { action: 'installUpdate', version: '0.6.0' }
const current = 'You’re up to date. Headquarters 0.5.0 is installed.'
const canceled = 'Update check canceled.'
const check = (page: Page) => page.getByRole('button', { name: 'Check for updates', exact: true })
const menu = (page: Page) => page.evaluate(() => dispatchEvent(new Event('hq:check-updates')))
const heading = (page: Page) => page.getByRole('heading', { name: 'App updates', exact: true })
const progress = (page: Page) => page.getByRole('dialog')
const cancelButton = (page: Page) => progress(page).getByRole('button', { name: 'Cancel', exact: true })

// Simulate native verification and confirmation only. No real updater, ZIP,
// release account, browser navigation or external request should be needed.
const test = base.extend<{ updater: Updater }>({
  updater: async ({ page, context, baseURL }, use) => {
    const updater: Updater = {
      calls: [],
      info: { version: '0.5.0', build: '500', arch: 'arm64', releases: true, autoUpdate: true },
      open: () => ({ opened: true }),
      download: () => {
        throw new Error('current')
      },
      install: () => ({ installing: true }),
    }
    const unexpected: string[] = []
    const origin = new URL(baseURL!).origin
    await context.route('**/*', (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === origin) {
        if (url.pathname === '/api/headquarters/status' && request.postData() === '{}')
          return route.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } })
        if (request.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue()
      }
      unexpected.push(url.pathname)
      return route.abort()
    })
    page.on('pageerror', (error) => unexpected.push(error.message))
    page.on('popup', () => unexpected.push('browser tab'))
    page.on('filechooser', () => unexpected.push('file chooser'))
    page.on('download', () => unexpected.push('browser download'))
    await page.exposeFunction('mockUpdater', (request: Request) => {
      updater.calls.push(request)
      switch (request.action) {
        case 'updateInfo':
          return updater.info
        case 'releases':
          return updater.open()
        case 'downloadUpdate':
          return updater.download()
        case 'cancelUpdate':
          return { cancelled: true }
        case 'installUpdate':
          return updater.install()
        default:
          unexpected.push('unrequested native operation')
          throw new Error('unexpected')
      }
    })
    await page.addInitScript((data) => {
      const key = 'headquarters.workspace.v1'
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
      const host = window as Window & { mockUpdater: (request: Request) => Promise<unknown>; replies: number }
      host.replies = 0
      async function postMessage(request: Request) {
        try {
          return await host.mockUpdater(request)
        } finally {
          if (request.action === 'downloadUpdate') host.replies++
        }
      }
      Object.defineProperty(window, 'webkit', { value: { messageHandlers: { hqImport: { postMessage } } } })
    }, empty())
    await use(updater)
    expect(unexpected).toEqual([])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!))).toEqual(
      empty(),
    )
  },
})

test.use({ userAgent: 'HeadquartersMac/1' })

test('Settings, deep links and the old update menu never initiate a download', async ({ page, updater }) => {
  await page.goto('/#/settings')
  await expect(check(page)).toBeEnabled()
  await expect(page.getByRole('button', { name: /^Choose update ZIP/ })).toBeEnabled()
  await page.evaluate(() => dispatchEvent(new Event('hq:updates')))
  await expect(heading(page)).toBeFocused()
  expect(updater.calls).toEqual([metadata])
  await page.goto('/#/settings/updates')
  await page.reload()
  await expect(heading(page)).toBeFocused()
  expect(updater.calls).toEqual([metadata, metadata])
})

test('the Mac menu checks once per invocation, including when Settings is not yet open', async ({
  page,
  updater,
}) => {
  await page.goto('/#/brief')
  await expect(page.getByLabel('Ask HQ anything')).toBeVisible()
  expect(updater.calls).toEqual([])
  await menu(page)
  await expect(page.getByText(current, { exact: true })).toBeVisible()
  expect(updater.calls).toEqual([metadata, download])
  await menu(page)
  await expect.poll(() => updater.calls).toEqual([metadata, download, download])
  await expect(check(page)).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a single check downloads and verifies before one native Install and Reopen, even on duplicate input', async ({
  page,
  updater,
}) => {
  const verifying = Promise.withResolvers<{ version: string }>()
  const confirming = Promise.withResolvers<{ installing: boolean }>()
  updater.download = () => verifying.promise
  updater.install = () => confirming.promise
  await page.goto('/#/settings')
  await expect(check(page)).toBeEnabled()
  await check(page).evaluate((node) => {
    const button = node as HTMLButtonElement
    button.click()
    button.click()
  })
  await expect(cancelButton(page)).toBeEnabled()
  await menu(page)
  await expect.poll(() => updater.calls).toEqual([metadata, download])
  verifying.resolve({ version: install.version })
  await expect(progress(page)).toContainText('Update verified')
  await expect.poll(() => updater.calls).toEqual([metadata, download, install])
  await expect(cancelButton(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await menu(page)
  await expect(progress(page)).toBeVisible()
  confirming.resolve({ installing: true })
  await expect(progress(page)).toContainText('Installing update')
  expect(updater.calls).toEqual([metadata, download, install])
})

test('network failure, a rejected signature and malformed native verification cannot trigger install', async ({
  page,
  updater,
}) => {
  await page.goto('/#/settings')
  for (const [code, message] of [
    ['network', 'Couldn’t reach GitHub. Check your connection and try again.'],
    ['invalid', 'Headquarters couldn’t verify the update. Nothing was installed.'],
    ['malformed', 'Headquarters couldn’t verify the update. Nothing was installed.'],
  ]) {
    updater.download = () => {
      if (code === 'malformed') return { version: 'not-a-version' }
      throw new Error(code)
    }
    await check(page).click()
    await expect(page.getByRole('alert')).toHaveText(message)
    await expect(progress(page)).toHaveCount(0)
    await expect(check(page)).toBeEnabled()
  }
  expect(updater.calls).toEqual([metadata, download, download, download])
})

for (const method of ['Cancel', 'Escape']) {
  test(method + ' abandons a check and ignores a later verified result', async ({ page, updater }) => {
    const pending = Promise.withResolvers<{ version: string }>()
    updater.download = () => pending.promise
    await page.goto('/#/settings')
    await check(page).click()
    await expect(cancelButton(page)).toBeEnabled()
    if (method === 'Escape') await page.keyboard.press('Escape')
    else await cancelButton(page).click()
    await expect.poll(() => updater.calls).toEqual([metadata, download, cancel])
    pending.resolve({ version: install.version })
    await page.waitForFunction(() => (window as Window & { replies: number }).replies === 1)
    await expect(page.getByText(canceled, { exact: true })).toBeVisible()
    await expect(check(page)).toBeEnabled()
    await expect(progress(page)).toHaveCount(0)
    expect(updater.calls).toEqual([metadata, download, cancel])
  })
}

test('cancelling the native install leaves the previous version available for another check', async ({
  page,
  updater,
}) => {
  updater.download = () => ({ version: install.version })
  updater.install = () => {
    throw new Error('cancelled')
  }
  await page.goto('/#/settings')
  await check(page).click()
  await expect(page.getByText('Update canceled. You’re still using version 0.5.0.')).toBeVisible()
  await expect(check(page)).toBeEnabled()
  await expect(progress(page)).toHaveCount(0)
  expect(updater.calls).toEqual([metadata, download, install])
})

test('unsaved drafts block the button and the dedicated update menu without a delayed check', async ({
  page,
  updater,
}) => {
  await page.goto('/#/settings')
  await expect(check(page)).toBeEnabled()
  const field = page.getByRole('textbox', { name: 'Display name' })
  await field.fill('Keep this draft')
  await menu(page)
  await expect(field).toHaveValue('Keep this draft')
  await expect(check(page)).toBeDisabled()
  await field.fill('')
  await expect(check(page)).toBeEnabled()
  await page.getByRole('button', { name: 'Daily brief', exact: true }).click()
  const brief = page.getByLabel('Ask HQ anything')
  await brief.fill('A second unsaved draft')
  await menu(page)
  await expect(check(page)).toBeDisabled()
  await page.getByRole('button', { name: 'Daily brief', exact: true }).click()
  await expect(brief).toHaveValue('A second unsaved draft')
  expect(updater.calls).toEqual([metadata, metadata])
})

test('the recovery instructions distinguish running locations, app verification and download storage', async ({
  page,
  updater,
}) => {
  await page.goto('/#/settings/updates')
  const alert = page.getByRole('alert')
  for (const [code, phrase] of [
    ['mounted', 'running from a mounted disk'],
    ['temporaryApp', 'opened Headquarters from a temporary location'],
    ['outside', 'running outside Applications'],
    ['name', 'This copy has a different name'],
    ['temporary', 'couldn’t save the update in a private folder'],
    ['installed', 'couldn’t verify the installed app'],
  ]) {
    updater.download = () => {
      throw new Error(code)
    }
    await check(page).press('Enter')
    await expect(alert).toContainText(phrase)
    await expect(check(page)).toBeFocused()
    if (code === 'temporary' || code === 'installed') {
      await expect(alert).toContainText('Headquarters-Mac-Apple-Silicon.zip')
      await expect(alert).toContainText(
        code === 'temporary' ? 'Choose update ZIP…' : 'replace Headquarters.app',
      )
    }
  }
  expect(updater.calls).toEqual([metadata, ...Array(6).fill(download)])
})

test('a failed replacement keeps the Intel recovery instructions while opening releases and clears them on a new check', async ({
  page,
  updater,
}) => {
  updater.info.arch = 'x86_64'
  updater.download = () => ({ version: install.version })
  updater.install = () => {
    throw new Error('readonly')
  }
  await page.goto('/#/settings/updates')
  await check(page).click()
  const alert = page.getByRole('alert')
  const link = page.getByRole('button', { name: 'View releases', exact: true })
  await expect(alert).toContainText('couldn’t replace the app in this folder')
  await expect(alert).toContainText('Headquarters-Mac-Intel.zip')
  await expect(alert).toContainText('in your home folder')
  await expect(check(page)).toBeFocused()
  const original = await alert.innerText()
  updater.open = () => {
    throw new Error('link')
  }
  for (let i = 0; i < 2; i++) {
    await link.press('Enter')
    await expect(alert).toHaveText(original + ' Couldn’t open GitHub. Try View releases again.')
    await expect(link).toBeFocused()
  }
  updater.open = () => ({ opened: true })
  await link.click()
  await expect(link).toBeFocused()
  await expect(alert).toHaveText(original)
  updater.download = () => {
    throw new Error('current')
  }
  await check(page).click()
  await expect(page.getByText(current, { exact: true })).toBeVisible()
  await expect(alert).toHaveCount(0)
  expect(updater.calls).toEqual([
    metadata,
    download,
    install,
    ...Array(3).fill({ action: 'releases' }),
    download,
  ])
})

test('a build without a release link gives usable replacement instructions', async ({ page, updater }) => {
  updater.info.releases = false
  updater.download = () => ({ version: install.version })
  updater.install = () => {
    throw new Error('replace')
  }
  await page.goto('/#/settings')
  await check(page).click()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('signed Apple silicon ZIP')
  await expect(alert).not.toContainText('View releases')
  await expect(alert).not.toContainText('in your home folder')
  await expect(page.getByRole('button', { name: 'View releases' })).toHaveCount(0)
  expect(updater.calls).toEqual([metadata, download, install])
})
