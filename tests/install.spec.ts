import { expect, test, type Page } from '@playwright/test'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const panel = (page: Page) => page.locator('main .install-choices')
const install = (page: Page) => page.getByRole('button', { name: 'Install', exact: true })
const download = (page: Page) => page.getByRole('button', { name: 'Download app', exact: true })

test.beforeEach(async ({ page }) => {
  await page.route('https://**', (route) => route.abort())
  await page.addInitScript(() => {
    // Never present an actual installation prompt in a test browser.
    addEventListener('beforeinstallprompt', (event) => {
      if (event.isTrusted) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    })
    const native = window.matchMedia.bind(window)
    const display = native('(display-mode: standalone)')
    window.matchMedia = (query) => (query === display.media ? display : native(query))
  })
})

async function open(page: Page) {
  await page.goto('/#/settings')
  await expect(panel(page)).toBeVisible()
}

async function standalone(page: Page, matches: boolean) {
  await page.evaluate((matches) => {
    const media = matchMedia('(display-mode: standalone)')
    Object.defineProperty(media, 'matches', { value: matches, configurable: true })
    media.dispatchEvent(new MediaQueryListEvent('change', { matches, media: media.media }))
  }, matches)
}

type Outcome = 'dismissed' | 'accepted' | 'reject-prompt' | 'reject-choice' | 'pending'
async function offer(page: Page, result: Outcome) {
  const prevented = await page.evaluate((result) => {
    const event = new Event('beforeinstallprompt', { cancelable: true })
    Object.defineProperties(event, {
      prompt: {
        value: async () => {
          sessionStorage.setItem('prompt-count', String(1 + Number(sessionStorage.getItem('prompt-count'))))
          if (result === 'reject-prompt') throw Error('Synthetic prompt failure')
        },
      },
      userChoice: {
        get() {
          if (result === 'reject-choice') return Promise.reject(Error('Synthetic choice failure'))
          if (result === 'pending')
            return new Promise((resolve) => {
              addEventListener('finish-install-test', () => resolve({ outcome: 'dismissed' }), { once: true })
            })
          return Promise.resolve({ outcome: result })
        },
      },
    })
    dispatchEvent(event)
    return event.defaultPrevented
  }, result)
  expect(prevented).toBe(true)
}

const finishPrompt = (page: Page) => page.evaluate(() => dispatchEvent(new Event('finish-install-test')))
const installed = (page: Page) => page.evaluate(() => dispatchEvent(new Event('appinstalled')))
const calls = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('prompt-count')))

test('dismissing the dialog prompt retires the action in Settings and keeps keyboard focus', async ({
  page,
}) => {
  await open(page)
  await offer(page, 'dismissed')
  await download(page).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Install', exact: true }).press('Enter')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(install(page)).toHaveCount(0)
  await expect(download(page)).toBeFocused()
  await expect(panel(page)).toContainText('Look for the install option')
  expect(await calls(page)).toBe(1)
})

test('both surfaces consume a single prompt and wait for it before using a new offer', async ({ page }) => {
  await open(page)
  await offer(page, 'pending')
  await install(page).click()
  await expect(install(page)).toBeDisabled()
  await expect(panel(page)).toContainText('Finish installing Headquarters in your browser.')
  await download(page).click()
  const dialog = page.getByRole('dialog')
  const action = dialog.getByRole('button', { name: 'Install', exact: true })
  await expect(action).toBeDisabled()
  await offer(page, 'accepted')
  await expect(action).toBeDisabled()
  expect(await calls(page)).toBe(1)
  await finishPrompt(page)
  await expect(action).toBeEnabled()
  await action.click()
  await expect(dialog).toContainText('Installation accepted')
  await expect(dialog).toContainText('Your browser is installing Headquarters.')
  await expect(action).toHaveCount(0)
  await installed(page)
  await expect(dialog).toContainText('Headquarters is installed on this device.')
  await page.keyboard.press('Escape')
  await expect(panel(page)).toContainText('Headquarters is installed on this device.')
  expect(await calls(page)).toBe(2)
})

for (const reason of ['reject-prompt', 'reject-choice'] as const) {
  test(
    'a failed ' + reason + ' is handled, announces guidance and permits a new prompt',
    async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await open(page)
      await offer(page, reason)
      await install(page).press('Enter')
      const error = panel(page).getByText(/The install prompt couldn’t open/)
      await expect(error).toContainText('Look for the install option')
      await expect(error).toHaveAttribute('aria-live', 'polite')
      await expect(error).toBeFocused()
      await expect(install(page)).toHaveCount(0)
      await offer(page, 'dismissed')
      await install(page).click()
      await expect(error).toHaveCount(0)
      expect(await calls(page)).toBe(2)
      expect(errors).toEqual([])
    },
  )
}

test('installation confirmation wins over an outstanding choice and queued offer', async ({ page }) => {
  await open(page)
  await offer(page, 'pending')
  await install(page).click()
  await offer(page, 'dismissed')
  await installed(page)
  await finishPrompt(page)
  await expect(panel(page)).toContainText('Headquarters is installed on this device.')
  await expect(install(page)).toHaveCount(0)
  await standalone(page, true)
  await expect(panel(page)).toContainText('You’re using the installed web app.')
  await standalone(page, false)
  await expect(panel(page)).toContainText('Headquarters is installed on this device.')
  expect(await calls(page)).toBe(1)
})

test('standalone display changes retire unused offers and update both installation surfaces', async ({
  page,
}) => {
  await open(page)
  await offer(page, 'dismissed')
  await expect(install(page)).toBeVisible()
  await standalone(page, true)
  await expect(panel(page)).toContainText('You’re using the installed web app.')
  await expect(install(page)).toHaveCount(0)
  await download(page).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('You’re using the installed web app.')
  await standalone(page, false)
  await expect(dialog).toContainText('Look for the install option')
  await expect(install(page)).toHaveCount(0)
  expect(await calls(page)).toBe(0)
})

for (const [platform, userAgent, guidance] of [
  [
    'iPad',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/17.5 Safari/605.1.15',
    'In Safari, tap Share, then Add to Home Screen.',
  ],
  [
    'Safari',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/17.5 Safari/605.1.15',
    'In Safari, choose File → Add to Dock if available.',
  ],
  [
    'Android',
    'Mozilla/5.0 (Linux; Android 14) Chrome/135 Mobile Safari/537.36',
    'Open your browser menu and look for Install app or Add to Home screen.',
  ],
  [
    'Firefox',
    'Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0',
    'To install Headquarters, open this page in Chrome or Edge and look for the install option.',
  ],
]) {
  test('installation guidance on ' + platform + ' without a browser offer', async ({ page }) => {
    await page.addInitScript(
      ({ platform, userAgent }) => {
        Object.defineProperty(navigator, 'userAgent', { value: userAgent })
        if (platform === 'iPad') {
          Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
          Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
        }
      },
      { platform, userAgent },
    )
    await page.setViewportSize({ width: 320, height: 568 })
    await open(page)
    await expect(panel(page)).toContainText(guidance)
    await expect(install(page)).toHaveCount(0)
    expect(await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}
