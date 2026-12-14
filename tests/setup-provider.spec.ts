import { expect, test, type Page } from '@playwright/test'
import { empty } from '../src/sample'

const provider = (page: Page, name: string) => page.getByRole('group', { name, exact: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const service = 'headquarters-v1'
const signedOut = { service, status: 'signed-out', accounts: [], ollama: true }
const state = 's'.repeat(43)

test.beforeEach(async ({ page }) => {
  // Start from the second step and let the real persisted state survive each redirect.
  const workspace = empty()
  workspace.setupStep = 'provider'
  workspace.profile.name = 'Private setup fixture'
  await page.addInitScript((data) => {
    const key = 'headquarters.workspace.v1'
    if (location.hostname === '127.0.0.1' && !localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify(data))
  }, workspace)
  await page.route('https://**', (route) => route.abort())
  await page.route('**/api/headquarters/**', (route) => route.abort())
  await page.route('**/api/headquarters/status', (route) => route.fulfill({ json: signedOut }))
})

async function expectSetup(page: Page) {
  await expect(page.getByRole('region', { name: 'AI providers' })).toBeVisible()
  await expect(button(page, 'Open chat')).toHaveCount(0)
  await expect(button(page, 'Use in chat')).toHaveCount(0)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!))
  expect(saved).toMatchObject({
    setupStep: 'provider',
    sample: false,
    profile: { name: 'Private setup fixture' },
    chats: [],
  })
  expect(new URL(page.url()).hash).toBe('')
  expect(new URL(page.url()).search).toBe('')
}

test('ChatGPT redirects stay in setup, show usage guidance and let the user switch providers', async ({
  page,
}) => {
  let signedIn = false
  const account = { id: 'synthetic', label: 'Test plan', active: true, signedIn: true }
  await page.route('**/api/headquarters/status', (route) =>
    route.fulfill({
      json: signedIn ? { ...signedOut, status: 'ready', accounts: [account] } : signedOut,
    }),
  )
  await page.route('**/api/headquarters/connect', (route) =>
    route.fulfill({ json: { service, state, binding: 'b'.repeat(43) } }),
  )
  await page.route('**/auth/start?*', (route) =>
    route.fulfill({ status: 302, headers: { location: '/?hq_callback=' + state } }),
  )
  await page.route('**/api/headquarters/finish', (route) => {
    expect(route.request().postDataJSON()).toEqual({ state, binding: 'b'.repeat(43) })
    signedIn = true
    return route.fulfill({ json: { service, accountId: account.id } })
  })
  await page.goto('/')
  await button(page, 'Continue with ChatGPT').click()
  await expect(page.getByRole('dialog')).toContainText('You’re using your ChatGPT plan')
  await button(page, 'Got it').click()
  await expect(provider(page, 'ChatGPT').getByRole('status')).toHaveText('Selected')
  await expectSetup(page)
  await provider(page, 'Local planner').getByRole('button', { name: 'Select' }).click()
  await expect(provider(page, 'Local planner').getByRole('status')).toHaveText('Selected')
  await expectSetup(page)
})

test('declining OpenRouter authorization keeps setup local, allows retry and never includes profile data', async ({
  page,
}) => {
  let attempts = 0
  await page.route('https://openrouter.ai/auth?*', (route) => {
    const url = new URL(route.request().url())
    expect(decodeURIComponent(url.href)).not.toContain('Private setup fixture')
    const back = new URL(url.searchParams.get('callback_url')!)
    if (++attempts === 1) back.searchParams.set('error', 'access_denied')
    else {
      back.searchParams.set('code', 'test-code')
      back.searchParams.set('state', url.searchParams.get('state')!)
    }
    return route.fulfill({ status: 302, headers: { location: back.href } })
  })
  await page.route('https://openrouter.ai/api/v1/auth/keys', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { key: 'temporary-fixture-key' },
    }),
  )
  const login = async () => {
    await provider(page, 'OpenRouter').getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('credits')
    await button(page, 'Continue to OpenRouter').click()
  }
  await page.goto('/')
  await login()
  await expect(page.getByRole('alert')).toContainText('cancelled')
  await expect(provider(page, 'Local planner').getByRole('status')).toHaveText('Selected')
  await expectSetup(page)
  await login()
  await expect(provider(page, 'OpenRouter').getByRole('status')).toHaveText('Selected')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expectSetup(page)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    'temporary-fixture-key',
  )
})

test('Ollama lookup needs an explicit action and model selection stays in setup at a narrow width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  let checks = 0
  await page.route('**/api/headquarters/ollama/connect', (route) => {
    checks++
    return route.fulfill({
      json: {
        service,
        ticket: 't'.repeat(43),
        models: [
          { id: 'a', name: 'First' },
          { id: 'b', name: 'Second' },
        ],
      },
    })
  })
  await page.route('**/api/headquarters/status', (route) =>
    route.fulfill({ json: { ...signedOut, ollamaActive: checks > 0 } }),
  )
  await page.goto('/')
  await provider(page, 'Ollama').getByRole('button', { name: 'Connect', exact: true }).click()
  expect(checks).toBe(0)
  await button(page, 'Check installed models').click()
  await page.getByRole('combobox').selectOption('b')
  await button(page, 'Select model').click()
  expect(checks).toBe(1)
  await expect(provider(page, 'Ollama').getByRole('status')).toHaveText('Selected')
  await expect(provider(page, 'Ollama')).toContainText('Active · b')
  await expectSetup(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test.describe('Mac window', () => {
  test.use({ userAgent: 'HeadquartersMac/1' })

  // A 204 simulates the native delegate opening a system browser while the
  // originating window stays on this document. No navigation leaves loopback.
  const id = 'd'.repeat(43)
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/headquarters/connect', (route) =>
      route.fulfill({ json: { service, state, binding: 'b'.repeat(43) } }),
    )
    await page.route('**/api/headquarters/desktop/start', (route) => {
      expect(route.request().postDataJSON()).toEqual({ provider: 'chatgpt', state, challenge: null })
      return route.fulfill({ json: { service, id } })
    })
    await page.route('**/desktop/open/' + id, (route) => route.fulfill({ status: 204 }))
  })

  for (const action of ['Cancel sign-in', 'Continue']) {
    test(action + ' cancels the pending desktop handoff and clears the temporary login', async ({ page }) => {
      await page.route('**/api/headquarters/desktop/poll', (route) =>
        route.fulfill({ json: { service, pending: true } }),
      )
      await page.route('**/api/headquarters/desktop/cancel', (route) => route.fulfill({ json: { service } }))
      await page.goto('/')
      const open = page.waitForRequest('**/desktop/open/' + id)
      await button(page, 'Continue with ChatGPT').click()
      await open
      await expect(button(page, 'Cancel sign-in')).toBeVisible()
      const cancellation = page.waitForRequest('**/api/headquarters/desktop/cancel')
      await button(page, action).click()
      expect((await cancellation).postDataJSON()).toEqual({ id })
      expect(await page.evaluate(() => sessionStorage.getItem('headquarters.oauth.v1'))).toBeNull()
      if (action === 'Continue') {
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bring in your information')
      } else {
        await expect(page.getByRole('alert')).toContainText('cancelled')
        await expect(button(page, 'Continue with ChatGPT')).toBeEnabled()
        await expect(provider(page, 'Local planner').getByRole('status')).toHaveText('Selected')
        await expectSetup(page)
      }
    })
  }

  test('desktop callback finishes in the same profile and clears its handoff state', async ({ page }) => {
    let ready = false
    const account = { id: 'mock', label: 'Test plan', active: true, signedIn: true }
    await page.route('**/api/headquarters/status', (route) =>
      route.fulfill({ json: ready ? { ...signedOut, status: 'ready', accounts: [account] } : signedOut }),
    )
    await page.route('**/api/headquarters/desktop/poll', (route) => {
      expect(route.request().postDataJSON()).toEqual({ id })
      return route.fulfill({ json: { service, result: { hq_callback: state } } })
    })
    await page.route('**/api/headquarters/finish', (route) => {
      expect(route.request().postDataJSON()).toEqual({ state, binding: 'b'.repeat(43) })
      ready = true
      return route.fulfill({ json: { service, accountId: account.id } })
    })
    await page.goto('/')
    await button(page, 'Continue with ChatGPT').click()
    await button(page, 'Got it').click()
    await expect(provider(page, 'ChatGPT').getByRole('status')).toHaveText('Selected')
    await expect(button(page, 'Cancel sign-in')).toHaveCount(0)
    expect(await page.evaluate(() => sessionStorage.getItem('headquarters.oauth.v1'))).toBeNull()
    await expectSetup(page)
  })

  test('a second desktop authorization after setup leaves Cancel sign-in accessible in Connections', async ({
    page,
  }) => {
    const nextId = 'n'.repeat(43)
    const retry = { state: 'r'.repeat(43), binding: 'p'.repeat(43) }
    await page.route('**/api/headquarters/desktop/start', (route) => {
      const request = route.request().postDataJSON()
      return route.fulfill({ json: { service, id: request.state === retry.state ? nextId : id } })
    })
    await page.route('**/desktop/open/' + nextId, (route) => route.fulfill({ status: 204 }))
    await page.route('**/api/headquarters/desktop/poll', (route) =>
      route.fulfill({
        json:
          route.request().postDataJSON().id === id
            ? { service, result: { hq_callback: state } }
            : { service, pending: true },
      }),
    )
    await page.route('**/api/headquarters/desktop/cancel', (route) => route.fulfill({ json: { service } }))
    await page.route('**/api/headquarters/finish', (route) => route.fulfill({ json: { service, retry } }))
    await page.goto('/')
    await button(page, 'Skip setup').click()
    await page.goto('/#/connections')
    const reopened = page.waitForRequest('**/desktop/open/' + nextId)
    await button(page, 'Continue with ChatGPT').click()
    await reopened
    await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeVisible()
    const cancelled = page.waitForRequest('**/api/headquarters/desktop/cancel')
    await button(page, 'Cancel sign-in').click()
    expect((await cancelled).postDataJSON()).toEqual({ id: nextId })
    await expect(button(page, 'Continue with ChatGPT')).toBeEnabled()
    expect(await page.evaluate(() => sessionStorage.getItem('headquarters.oauth.v1'))).toBeNull()
  })

  test('unavailable built-in companion offers retry without a redundant download', async ({ page }) => {
    let online = false
    await page.route('**/api/headquarters/status', (route) =>
      online ? route.fulfill({ json: signedOut }) : route.abort(),
    )
    await page.goto('/')
    const plan = provider(page, 'ChatGPT')
    await expect(plan).toContainText('built-in companion')
    await expect(button(page, 'Set up ChatGPT')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Download Headquarters' })).toHaveCount(0)
    online = true
    await plan.getByRole('button', { name: 'Check again' }).click()
    await expect(button(page, 'Continue with ChatGPT')).toBeEnabled()
    await expectSetup(page)
  })
})
