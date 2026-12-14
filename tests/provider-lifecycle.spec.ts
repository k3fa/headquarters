import { test, expect, type Page } from '@playwright/test'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const sender = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true })
const provider = (page: Page, name: string) => page.getByRole('group', { name, exact: true })
const offline = { service: 'headquarters-v1', status: 'signed-out', accounts: [] }

test.beforeEach(async ({ page }) => {
  await page.route('https://**', (route) => route.abort())
  await page.route('**/api/headquarters/**', (route) => route.fulfill({ json: offline }))
})

test('a failed model lookup cannot silently send the next prompt under another account', async ({ page }) => {
  let active = 'Alpha'
  const sent: { accountId: string; messages: { role: string; content: string }[] }[] = []
  await page.route('**/api/headquarters/**', async (route) => {
    const endpoint = route.request().url().split('/').at(-1)
    const respond = (payload: object, status = 200) =>
      route.fulfill({ status, json: { service: 'headquarters-v1', ...payload } })
    if (endpoint === 'status')
      return respond({
        status: 'ready',
        accounts: [{ id: active, label: active, signedIn: true, active: true }],
      })
    if (endpoint === 'models') {
      expect(route.request().postDataJSON().accountId).toBe('Alpha')
      active = 'Beta'
      return respond({ error: 'account_changed' }, 409)
    }
    if (endpoint === 'ask') {
      sent.push(route.request().postDataJSON())
      return respond({ text: 'Synthetic reply' })
    }
    return route.abort()
  })
  await page.goto('/#/connections')
  await expect(provider(page, 'ChatGPT')).toContainText('Alpha')
  await button(page, 'Model · Automatic').click()
  await expect(page.getByRole('dialog')).toContainText('active ChatGPT account changed')
  await page.keyboard.press('Escape')
  await provider(page, 'ChatGPT').getByText('Use in chat').click()
  await button(page, 'Add context 0 selected').click()
  await page.getByText('Choose individual notes').click()
  await page.getByRole('checkbox', { name: 'Atlas launch questions' }).check()
  await button(page, 'Use selection').click()
  await sender(page).fill('Confidential Alpha prompt')
  await button(page, 'Send message').click()
  await expect(page.getByRole('log')).toContainText(/active ChatGPT account changed|Synthetic reply/)
  expect(sent.map((call) => call.accountId)).toEqual([])
  await expect(page.getByRole('log')).toContainText('active ChatGPT account changed')
  await page.goto('/#/connections')
  await expect(provider(page, 'ChatGPT')).toContainText('Beta')
  await provider(page, 'ChatGPT').getByText('Use in chat').click()
  await expect(button(page, 'Add context 0 selected')).toBeVisible()
  await sender(page).fill('New request')
  await button(page, 'Send message').click()
  await expect(page.getByText('Synthetic reply')).toBeVisible()
  expect(sent).toHaveLength(1)
  expect(sent[0].accountId).toBe('Beta')
  expect(sent[0].messages.map((message) => message.role)).toEqual(['system', 'user'])
  expect(sent[0].messages.at(-1)?.content).toBe('New request')
  expect(JSON.stringify(sent)).not.toMatch(/Confidential Alpha prompt|Atlas launch questions/)
})

test('an expired OpenRouter key is cleared even with a nonnumeric error body', async ({ page }) => {
  let attempts = 0
  await page.route('https://openrouter.ai/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/auth') {
      const callback = new URL(url.searchParams.get('callback_url')!)
      callback.searchParams.set('state', url.searchParams.get('state')!)
      callback.searchParams.set('code', 'synthetic-code')
      return route.fulfill({ status: 302, headers: { location: callback.href } })
    }
    const headers = { 'access-control-allow-origin': '*' }
    if (url.pathname === '/api/v1/auth/keys')
      return route.fulfill({ headers, json: { key: 'temporary-synthetic-key' } })
    if (url.pathname === '/api/v1/chat/completions') {
      attempts++
      return route.fulfill({
        status: 401,
        headers,
        json: { error: { code: 'invalid_api_key', message: 'Mock provider details' } },
      })
    }
    return route.abort()
  })
  await page.goto('/#/connections')
  await provider(page, 'OpenRouter').getByText('Connect', { exact: true }).click()
  await button(page, 'Continue to OpenRouter').click()
  await provider(page, 'OpenRouter').getByText('Open chat', { exact: true }).click()
  await sender(page).fill('Synthetic question')
  await button(page, 'Send message').click()
  await expect(page.getByRole('log').getByRole('alert')).toContainText('Sign in again')
  await expect(button(page, 'Choose provider, Local planner')).toBeVisible()
  await page.goto('/#/connections')
  await expect(provider(page, 'OpenRouter').getByText('Connect', { exact: true })).toBeVisible()
  expect(attempts).toBe(1)
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toMatch(
    /temporary-synthetic-key|Mock provider details/,
  )
})

test('a narrowed ChatGPT grant requires new consent and does not replay a submitted question', async ({
  page,
}) => {
  let authorized = true
  let attempts = 0
  await page.route('**/api/headquarters/**', async (route) => {
    const endpoint = route.request().url().split('/').at(-1)
    if (endpoint === 'status')
      return route.fulfill({
        json: {
          service: 'headquarters-v1',
          status: authorized ? 'ready' : 'signed-out',
          accounts: [{ id: 'plan-test', label: 'Test plan', active: true, signedIn: true }],
        },
      })
    if (endpoint === 'ask') {
      attempts++
      authorized = false
      return route.fulfill({ status: 403, json: { service: 'headquarters-v1', error: 'plan_disabled' } })
    }
    return route.abort()
  })
  await page.goto('/#/connections')
  await provider(page, 'ChatGPT').getByText('Use in chat').click()
  await sender(page).fill('Test only')
  await button(page, 'Send message').click()
  await expect(page.getByRole('log').getByRole('alert')).toContainText('plan use is off')
  await expect(button(page, 'Choose provider, Local planner')).toBeVisible()
  await page.goto('/#/connections')
  await expect(button(page, 'Continue with ChatGPT')).toBeVisible()
  expect(attempts).toBe(1)
})
