import { expect, test as base, type Page } from '@playwright/test'
import { empty } from '../src/sample'

type Request =
  { action: 'updateInfo' | 'chooseUpdate' | 'releases' } | { action: 'installUpdate'; version: string }
type Bridge = {
  calls: Request[]
  choose: () => unknown
  install: () => unknown
}

const info = { version: '0.4.1', build: '401', arch: 'arm64', releases: true }
const metadata = { action: 'updateInfo' }
const choose = { action: 'chooseUpdate' }
const install = { action: 'installUpdate', version: '0.5.0' }
const heading = (page: Page) => page.getByRole('heading', { name: 'App updates', exact: true })
const zip = (page: Page) => page.getByRole('button', { name: /^Choose update ZIP/ })
const releases = (page: Page) => page.getByRole('button', { name: 'View releases', exact: true })
const menu = (page: Page) => page.evaluate(() => dispatchEvent(new Event('hq:updates')))
const workspace = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!))

// The synthetic native side is the only source of version information and
// update decisions. No browser navigation, installer or real ZIP is needed.
const test = base.extend<{ bridge: Bridge }>({
  bridge: async ({ page, context, baseURL }, use) => {
    const bridge: Bridge = {
      calls: [],
      choose: () => ({ version: install.version }),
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
    await page.exposeFunction('mockUpdater', (request: Request) => {
      bridge.calls.push(request)
      switch (request.action) {
        case 'updateInfo':
          return info
        case 'releases':
          return { opened: true }
        case 'chooseUpdate':
          return bridge.choose()
        case 'installUpdate':
          return bridge.install()
      }
    })
    await page.addInitScript((data) => {
      localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data))
      const postMessage = (request: Request) =>
        (window as Window & { mockUpdater: (request: Request) => Promise<unknown> }).mockUpdater(request)
      Object.defineProperty(window, 'webkit', { value: { messageHandlers: { hqImport: { postMessage } } } })
    }, empty())
    await use(bridge)
    expect(unexpected).toEqual([])
  },
})

test('browser Settings ignores the Mac update menu even with a matching script handler', async ({
  page,
  bridge,
}) => {
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  await menu(page)
  await expect(heading(page)).toHaveCount(0)
  await expect(zip(page)).toHaveCount(0)
  await expect(releases(page)).toHaveCount(0)
  expect(bridge.calls).toEqual([])
})

test.describe('Mac app updates', () => {
  test.use({ userAgent: 'HeadquartersMac/1' })

  test('menu protects an open note, focuses App updates and delegates releases only on request', async ({
    page,
    bridge,
  }) => {
    await page.goto('/#/notes')
    await page.getByRole('button', { name: 'Add note' }).click()
    const note = page.getByRole('dialog').getByRole('textbox', { name: 'Note', exact: true })
    await note.fill('Local draft')
    await menu(page)
    await expect(note).toHaveValue('Local draft')
    expect(bridge.calls).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await menu(page)
    await expect(heading(page)).toBeFocused()
    await expect(page.getByRole('main')).toContainText('Version 0.4.1 (build 401) · Apple silicon')
    expect(bridge.calls).toEqual([metadata])
    const settings = page.url()
    await releases(page).click()
    await expect.poll(() => bridge.calls).toEqual([metadata, { action: 'releases' }])
    expect(page.url()).toBe(settings)
    expect(page.context().pages()).toHaveLength(1)
    expect(await workspace(page)).toEqual(empty())
  })

  test('the display name draft disables update installation until the edit is resolved', async ({
    page,
    bridge,
  }) => {
    await page.goto('/#/settings')
    await expect(zip(page)).toBeEnabled()
    const field = page.getByRole('textbox', { name: 'Display name' })
    await field.fill('Pending edit')
    await menu(page)
    await expect(field).toHaveValue('Pending edit')
    await expect(zip(page)).toBeDisabled()
    await field.fill('')
    await expect(zip(page)).toBeEnabled()
    expect(bridge.calls).toEqual([metadata])
  })

  test('the menu and a canceled picker restore focus while WebKit pauses animation frames', async ({
    page,
    bridge,
  }) => {
    const picker = Promise.withResolvers<never>()
    bridge.choose = () => picker.promise
    await page.goto('/#/brief')
    await page.getByRole('textbox', { name: 'Ask HQ anything' }).focus()
    await page.evaluate(() => {
      window.requestAnimationFrame = () => 1
    })
    await menu(page)
    await expect(heading(page)).toBeFocused()
    await zip(page).press('Enter')
    await expect(page.getByRole('dialog')).toBeVisible()
    picker.reject(new Error('cancelled'))
    await expect(zip(page)).toBeFocused()
    expect(bridge.calls).toEqual([metadata, choose])
  })

  for (const [path, label, section] of [
    ['brief', 'Ask HQ anything', 'Daily brief'],
    ['chat', 'Message', 'AI chat'],
  ]) {
    test('the update menu keeps the ' + path + ' draft and prevents restart', async ({ page, bridge }) => {
      await page.goto('/#/' + path)
      const field = page.getByRole('textbox', { name: label, exact: true })
      await field.fill('Draft on this device')
      await menu(page)
      await expect(heading(page)).toBeFocused()
      await expect(zip(page)).toBeDisabled()
      await page.getByRole('button', { name: section, exact: true }).click()
      await expect(field).toHaveValue('Draft on this device')
      expect(bridge.calls).toEqual([metadata])
    })
  }

  test('a failed workspace save keeps installation disabled after the draft editor closes', async ({
    page,
    bridge,
  }) => {
    await page.goto('/#/settings')
    await expect(zip(page)).toBeEnabled()
    await page.evaluate(() => {
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && key === 'headquarters.workspace.v1')
          throw new DOMException('Synthetic quota', 'QuotaExceededError')
        return original.call(this, key, value)
      }
    })
    await page.getByRole('textbox', { name: 'Display name' }).fill('Not persisted')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Finish saving your workspace before updating.')).toBeVisible()
    await expect(zip(page)).toBeDisabled()
    expect(await workspace(page)).toEqual(empty())
    expect(bridge.calls).toEqual([metadata])
  })

  test('a current, wrong-architecture or unverifiable ZIP never triggers installation', async ({
    page,
    bridge,
  }) => {
    await page.goto('/#/settings')
    for (const [code, message] of [
      ['current', 'This version is already installed.'],
      ['older', 'This ZIP is older than your installed version. Choose a newer release.'],
      [
        'location',
        'Headquarters couldn’t update this copy. Click View releases and download Headquarters-Mac-Apple-Silicon.zip. Quit Headquarters and unzip the download. In Finder, replace Headquarters.app in Applications with the new copy, then open it from Applications.',
      ],
      ['architecture', 'Choose the Apple silicon ZIP for this Mac.'],
      ['invalid', 'This update couldn’t be verified. Download the ZIP again from the latest release.'],
    ]) {
      bridge.choose = () => {
        throw new Error(code)
      }
      await zip(page).click()
      await expect(page.getByText(message, { exact: true })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(zip(page)).toBeEnabled()
    }
    expect(bridge.calls).toEqual([metadata, choose, choose, choose, choose, choose])
    expect(await workspace(page)).toEqual(empty())
  })

  test('cancelling the native confirmation allows a fresh selection without changing the workspace', async ({
    page,
    bridge,
  }) => {
    bridge.install = () => {
      throw new Error('cancelled')
    }
    await page.goto('/#/settings')
    await zip(page).click()
    await expect.poll(() => bridge.calls).toEqual([metadata, choose, install])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('Update canceled. You’re still using version 0.4.1.')).toBeVisible()
    await expect(zip(page)).toBeEnabled()
    bridge.choose = () => {
      throw new Error('cancelled')
    }
    await zip(page).click()
    await expect.poll(() => bridge.calls).toEqual([metadata, choose, install, choose])
    await expect(zip(page)).toBeEnabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await workspace(page)).toEqual(empty())
  })

  test('one selection verifies and confirms the exact returned version once, even on repeated activation', async ({
    page,
    bridge,
  }) => {
    const picker = Promise.withResolvers<{ version: string }>()
    const confirmation = Promise.withResolvers<{ installing: boolean }>()
    bridge.choose = () => picker.promise
    bridge.install = () => confirmation.promise
    await page.goto('/#/settings')
    await expect(zip(page)).toBeEnabled()
    await zip(page).evaluate((node) => {
      const button = node as HTMLButtonElement
      button.click()
      button.click()
    })
    const progress = page.getByRole('dialog')
    await expect(progress).toContainText('Verifying update')
    await page.keyboard.press('Escape')
    await menu(page)
    await expect(progress).toBeVisible()
    await expect.poll(() => bridge.calls).toEqual([metadata, choose])
    picker.resolve({ version: install.version })
    await expect.poll(() => bridge.calls).toEqual([metadata, choose, install])
    await expect(progress).toContainText('Update verified')
    confirmation.resolve({ installing: true })
    await expect(progress).toContainText('Installing update')
    await menu(page)
    await expect(progress).toBeVisible()
    expect(bridge.calls).toEqual([metadata, choose, install])
    expect(await workspace(page)).toEqual(empty())
  })
})
