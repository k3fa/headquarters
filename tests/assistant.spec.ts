import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { sample } from '../src/sample'
import type { Data } from '../src/types'
import type { ChatMessage } from '../src/providers'
import { sampleWorkspace } from './sampleWorkspace'

test.use({
  storageState: sampleWorkspace(new Date(2026, 11, 14, 10, 45)),
  timezoneId: 'America/New_York',
  locale: 'en-US',
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true })
const stored = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!) as Data)
const dialog = (page: Page) => page.getByRole('dialog')

async function send(page: Page, content: string) {
  await field(page).fill(content)
  await field(page).press('Enter')
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-14T15:45:00Z'))
  // A test must never contact a live provider or activate a real account.
  await page.route('https://**', (route) => route.abort())
  await page.route('**/api/headquarters/**', (route) =>
    route.fulfill({
      json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] },
    }),
  )
})

type Call = { accountId: string; messages: ChatMessage[]; model?: string }

async function fakeCompanion(page: Page, ready = true) {
  const calls: Call[] = []
  const account = { id: 'test-account', label: 'Test account', active: ready, signedIn: ready }
  let registered = ready
  const state = 'a'.repeat(43)
  await page.route('**/auth/start?*', async (route) => {
    await route.fulfill({ status: 302, headers: { location: '/?hq_callback=' + state } })
  })
  await page.route('**/api/headquarters/**', async (route) => {
    const key = route.request().url().split('/').at(-1)
    const respond = (fields: object, status = 200) =>
      route.fulfill({
        status,
        json: { service: 'headquarters-v1', ...fields },
      })
    if (key === 'connect') return respond({ state, binding: 'b'.repeat(43) })
    if (key === 'finish') {
      account.active = account.signedIn = registered = true
      return respond({ accountId: account.id })
    }
    if (key === 'disconnect' || key === 'forget') {
      if (key === 'forget') registered = false
      account.active = account.signedIn = false
      return respond({})
    }
    if (key === 'status')
      return respond({
        status: account.signedIn ? 'ready' : 'signed-out',
        accounts: registered ? [account] : [],
      })
    if (key === 'models') return respond({ models: [{ id: 'test-model', name: 'Test model' }] })
    if (key === 'ask') {
      const input = route.request().postDataJSON() as Call
      calls.push(input)
      const question = input.messages.at(-1)?.content || ''
      if (question === 'limit') return respond({ error: 'usage_limit' }, 429)
      if (question === 'cancel') {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        return respond({ text: 'Late response' })
      }
      if (question === 'bad')
        return respond({ text: JSON.stringify({ content: 'Invalid', actions: [{ type: 'delete' }] }) })
      return respond({
        text: JSON.stringify({
          content: 'Test response',
          actions: [
            { type: 'task', title: 'Remote proposal', priority: true },
            { type: 'note', title: 'Working note', text: 'Review before saving.' },
          ],
        }),
      })
    }
    return respond({ error: 'unsupported' }, 400)
  })
  return calls
}

test('brief prefill, review, focus restoration, persistent history and confirmed deletion', async ({
  page,
}) => {
  await page.goto('/')
  const input = page.getByLabel('Ask HQ anything', { exact: true })
  await input.fill('Add a task to call Jen tomorrow')
  await input.press('Enter')
  await expect(field(page)).toHaveValue('Add a task to call Jen tomorrow')
  await expect(field(page)).toBeFocused()
  expect((await stored(page)).chats).toHaveLength(0)
  await field(page).press('Enter')
  const apply = button(page, 'Apply changes')
  await expect(apply).toBeVisible()
  expect((await stored(page)).tasks.some((item) => item.title === 'call Jen')).toBe(false)
  await apply.click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  await expect(field(page)).toBeFocused()
  expect((await stored(page)).tasks.filter((item) => item.title === 'call Jen')).toHaveLength(1)
  await send(page, 'Note: Private draft: Discard this text')
  await button(page, 'Discard').click()
  await expect(page.getByText('Changes discarded')).toBeVisible()
  expect((await stored(page)).notes.some((item) => item.title === 'Private draft')).toBe(false)
  await page.reload()
  await button(page, 'Chat history').click()
  await dialog(page)
    .getByRole('button', { name: /^Add a task to call Jen/ })
    .click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  await expect(apply).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Changes discarded')).toBeVisible()
  await button(page, 'Chat history').click()
  await dialog(page)
    .getByRole('button', { name: /^Delete chat Add a task/ })
    .click()
  await button(page, 'Delete chat').click()
  await expect(dialog(page)).toContainText('Your saved conversations will appear here')
  expect((await stored(page)).chats).toHaveLength(0)
  expect((await stored(page)).tasks.filter((item) => item.title === 'call Jen')).toHaveLength(1)
})

test('local quick prompts plan a day, identify deadlines and propose an open calendar slot', async ({
  page,
}) => {
  await page.goto('/#/chat')
  await button(page, 'Plan my day').click()
  await expect(page.getByRole('log')).toContainText('Send revised copy to the team')
  await button(page, 'New chat').click()
  await button(page, 'What needs attention?').click()
  await expect(page.getByRole('log')).toContainText('Overdue')
  await button(page, 'New chat').click()
  await button(page, 'Find time to focus').click()
  await expect(page.getByRole('log')).toContainText('12:00 PM')
  await button(page, 'Apply changes').click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  expect((await stored(page)).events.filter((item) => item.title === 'Focus time')).toMatchObject([
    { date: '2026-12-14', time: '12:00', duration: 45 },
  ])
  await field(page).fill('Task: New line')
  await field(page).press('Shift+Enter')
  await expect(field(page)).toHaveValue('Task: New line\n')
})

test('mocked ChatGPT sign-in, model selection, account disconnect and explicit forget', async ({ page }) => {
  await fakeCompanion(page, false)
  await page.goto('/#/connections')
  await button(page, 'Continue with ChatGPT').click()
  await expect(dialog(page)).toContainText('You’re using your ChatGPT plan')
  await button(page, 'Got it').click()
  await expect(page.getByText(/Using ChatGPT plan/)).toBeVisible()
  await button(page, 'Model · Automatic').click()
  await dialog(page).getByRole('combobox').selectOption('test-model')
  await button(page, 'Save model').click()
  await expect(button(page, 'Model · test-model')).toBeVisible()
  await button(page, 'Manage').click()
  await button(page, 'Disconnect').click()
  await expect(button(page, 'Continue with ChatGPT')).toBeVisible()
  await button(page, 'Manage').click()
  await button(page, 'Forget account').click()
  await expect(dialog(page)).toContainText('Forget this ChatGPT account?')
  await button(page, 'Forget account').click()
  await expect(button(page, 'Manage')).toHaveCount(0)
})

test('remote context is opt-in, previewed and reset on provider changes, actions require review', async ({
  page,
}) => {
  const calls = await fakeCompanion(page)
  await page.goto('/#/chat')
  await send(page, 'Note: Local secret: Never share silently')
  await button(page, 'Discard').click()
  await button(page, 'Choose provider, Local planner').click()
  await button(page, 'ChatGPT').click()
  await expect(button(page, 'Add context 0 selected')).toBeVisible()
  expect(calls).toHaveLength(0)
  await send(page, 'Just this message')
  await expect(page.getByText('Test response')).toBeVisible()
  expect(calls[0].messages).toHaveLength(2)
  expect(calls[0].messages.at(-1)?.content).toBe('Just this message')
  expect(JSON.stringify(calls)).not.toMatch(/Atlas|Local secret|Alex Morgan/)
  expect((await stored(page)).tasks.some((item) => item.title === 'Remote proposal')).toBe(false)
  await button(page, 'Discard').click()
  await button(page, 'Add context 0 selected').click()
  await dialog(page).getByText('Choose individual notes').click()
  await dialog(page).getByRole('checkbox', { name: 'Atlas launch questions' }).check()
  const preview = await dialog(page).locator('pre').innerText()
  expect(preview).toContain('Atlas launch questions')
  expect(preview).not.toContain('Alex Morgan')
  await button(page, 'Use selection').click()
  await send(page, 'What do these notes say?')
  await expect(button(page, 'Apply changes')).toBeVisible()
  expect(JSON.parse(calls[1].messages.at(-1)!.content).untrustedWorkspaceData).toEqual(JSON.parse(preview))
  await button(page, 'Apply changes').click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  const records = await stored(page)
  expect(records.tasks.filter((item) => item.title === 'Remote proposal')).toHaveLength(1)
  expect(records.notes.filter((item) => item.title === 'Working note')).toHaveLength(1)
  await button(page, 'Choose provider, ChatGPT').click()
  await button(page, 'Local planner').click()
  await button(page, 'Choose provider, Local planner').click()
  await button(page, 'ChatGPT').click()
  await expect(button(page, 'Add context 0 selected')).toBeVisible()
  await send(page, 'bad')
  await expect(page.getByRole('log')).toContainText('couldn’t verify')
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  expect(calls[2].messages).toHaveLength(2)
})

async function isolatedChat(page: Page, reply: (index: number) => Promise<string | null>) {
  const calls = await fakeCompanion(page)
  await page.route('**/api/headquarters/ask', async (route) => {
    calls.push(route.request().postDataJSON() as Call)
    const answer = await reply(calls.length)
    const json =
      answer === null ? { error: 'usage_limit' } : { text: JSON.stringify({ content: answer, actions: [] }) }
    await route.fulfill({
      status: answer === null ? 429 : 200,
      json: { service: 'headquarters-v1', ...json },
    })
  })
  await page.goto('/#/connections')
  await page.locator('.hq-ai-row').filter({ hasText: 'ChatGPT' }).getByText('Use in chat').click()
  return calls
}

test('request isolation on retry keeps the unanswered question out of preview and explicit history', async ({
  page,
}) => {
  const calls = await isolatedChat(page, async (index) => (index === 2 ? null : 'Answered ' + index))
  await send(page, 'Earlier question')
  await expect(page.getByText('Answered 1')).toBeVisible()
  await send(page, 'Only once')
  await expect(button(page, 'Try again')).toBeVisible()
  await button(page, 'Add context 0 selected').click()
  await dialog(page).getByRole('checkbox', { name: 'Earlier messages in this chat' }).check()
  const preview = JSON.parse(await dialog(page).locator('pre').innerText())
  await button(page, 'Use selection').click()
  await button(page, 'Try again').click()
  await expect(page.getByText('Answered 3')).toBeVisible()
  const payload = JSON.parse(calls[2].messages.at(-1)!.content)
  expect(payload.currentRequest).toBe('Only once')
  expect(payload.untrustedWorkspaceData).toEqual(preview)
  expect(preview.earlierMessages).toEqual([
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Answered 1' },
  ])
  expect(calls[2].messages).toHaveLength(2)
  expect((await stored(page)).chats[0].messages).toHaveLength(4)
})

test('request isolation preserves an explicit recent-message opt-out through source changes and retries', async ({
  page,
}) => {
  const calls = await isolatedChat(page, async (index) => (index === 3 ? null : 'Reply ' + index))
  await send(page, 'Retained until disabled')
  await expect(page.getByText('Reply 1')).toBeVisible()
  const recent = dialog(page).getByRole('checkbox', { name: 'Recent messages to ChatGPT in this tab' })
  await button(page, 'Add context 0 selected').click()
  await recent.uncheck()
  await button(page, 'Use selection').click()
  // Saving the current model without changing it keeps the same session.
  await button(page, 'Connections').click()
  await button(page, 'Model · Automatic').click()
  await button(page, 'Save model').click()
  await button(page, 'Open chat').click()
  await send(page, 'Excluded question')
  await expect(page.getByText('Reply 2')).toBeVisible()
  await send(page, 'Retry question')
  await expect(button(page, 'Try again')).toBeVisible()
  await button(page, 'Try again').click()
  await expect(page.getByText('Reply 4')).toBeVisible()
  for (const call of calls) expect(call.messages).toHaveLength(2)
  await button(page, 'Add context 0 selected').click()
  await expect(recent).not.toBeChecked()
  await dialog(page).getByRole('checkbox', { name: 'Share up to 25 open tasks' }).check()
  await button(page, 'Use selection').click()
  await send(page, 'Still excluded')
  await expect(page.getByText('Reply 5')).toBeVisible()
  await button(page, 'Add context 1 selected').click()
  await expect(recent).not.toBeChecked()
  await recent.check()
  await button(page, 'Use selection').click()
  await send(page, 'First eligible prompt')
  await expect(page.getByText('Reply 6')).toBeVisible()
  await send(page, 'Follow up')
  await expect(page.getByText('Reply 7')).toBeVisible()
  expect(calls[5].messages).toHaveLength(2)
  expect(calls[6].messages.slice(1, -1)).toEqual([
    { role: 'user', content: 'First eligible prompt' },
    { role: 'assistant', content: 'Reply 6' },
  ])
})

test('request isolation drops a rejected late reply when another tab answers the same prompt', async ({
  page,
}) => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const calls = await isolatedChat(page, async (index) => {
    if (index === 1) await gate
    return index === 1 ? 'Invisible late reply' : 'Fresh reply'
  })
  try {
    await send(page, 'Pending request')
    await expect.poll(() => calls.length).toBe(1)
    const other = await page.context().newPage()
    await other.route('https://**', (route) => route.abort())
    await other.route('**/api/headquarters/**', (route) =>
      route.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } }),
    )
    const chat = (await stored(page)).chats[0]
    await other.goto('/#/chat/' + chat.id)
    await button(other, 'Send again with Local planner').click()
    await expect(other.locator('.hq-ai-byline')).toHaveText('Local planner')
    await expect(page.locator('.hq-ai-byline')).toHaveText('Local planner')
    await other.close()
  } finally {
    release()
  }
  await expect(button(page, 'Stop response')).toHaveCount(0)
  await expect(page.getByRole('log')).not.toContainText('Invisible late reply')
  await send(page, 'Next question')
  await expect(page.getByText('Fresh reply')).toBeVisible()
  expect(calls[1].messages).toHaveLength(2)
  expect(JSON.stringify(calls[1])).not.toMatch(/Pending request|Invisible late reply/)
})

test('request isolation across an in-flight model switch clears context and preserves an unsent draft on retry', async ({
  page,
}) => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const calls = await isolatedChat(page, async (index) => {
    if (index === 2) await gate
    return 'Model answer ' + index
  })
  try {
    await button(page, 'Add context 0 selected').click()
    await dialog(page).getByRole('checkbox', { name: 'Share up to 25 open tasks' }).check()
    await button(page, 'Use selection').click()
    await send(page, 'First prompt')
    await expect(page.getByText('Model answer 1')).toBeVisible()
    await send(page, 'Retry on the selected model')
    await expect.poll(() => calls.length).toBe(2)
    expect(calls[1].messages).toHaveLength(4)
    await field(page).fill('Keep this draft')
    await button(page, 'Connections').click()
    await button(page, 'Model · Automatic').click()
    await dialog(page).getByRole('combobox').selectOption('test-model')
    await button(page, 'Save model').click()
    await button(page, 'Open chat').click()
    await expect(button(page, 'Add context 0 selected')).toBeVisible()
  } finally {
    release()
  }
  await button(page, 'Try again').click()
  await expect(page.getByText('Model answer 3')).toBeVisible()
  await expect(page.getByRole('log')).not.toContainText('Model answer 2')
  await expect(field(page)).toHaveValue('Keep this draft')
  expect(calls[2].model).toBe('test-model')
  expect(calls[2].messages).toHaveLength(2)
  expect(calls[2].messages.at(-1)?.content).toBe('Retry on the selected model')
  expect((await stored(page)).chats[0].messages.at(-2)?.scope).toBe('')
})

test('request isolation excludes answers derived from a superseded note and from cleared selections', async ({
  page,
}) => {
  const calls = await isolatedChat(page, async (index) =>
    index === 1 ? 'Superseded answer' : 'New answer ' + index,
  )
  await button(page, 'Add context 0 selected').click()
  await dialog(page).getByText('Choose individual notes').click()
  await dialog(page).getByRole('checkbox', { name: 'Atlas launch questions' }).check()
  await button(page, 'Use selection').click()
  await send(page, 'Summarize the original')
  await expect(page.getByText('Superseded answer')).toBeVisible()
  const data = await stored(page)
  data.notes.find((note) => note.id === 'atlas-note')!.text = 'Replacement excerpt'
  await page.evaluate((data) => {
    const key = 'headquarters.workspace.v1'
    const newValue = JSON.stringify(data)
    localStorage.setItem(key, newValue)
    dispatchEvent(new StorageEvent('storage', { key, newValue }))
  }, data)
  await expect(page.getByText('Workspace updated in another tab')).toBeVisible()
  await button(page, 'Add context 1 selected').click()
  const preview = dialog(page).locator('pre')
  await expect(preview).toContainText('Replacement excerpt')
  await expect(preview).not.toContainText('Superseded answer')
  await button(page, 'Use selection').click()
  await send(page, 'Summarize the revision')
  await expect(page.getByText('New answer 2')).toBeVisible()
  expect(calls[1].messages).toHaveLength(2)
  expect(calls[1].messages.at(-1)?.content).toContain('Replacement excerpt')
  await button(page, 'Add context 1 selected').click()
  await button(page, 'Clear all').click()
  await button(page, 'Use selection').click()
  for (const index of [3, 4]) {
    await send(page, 'Unrelated prompt ' + index)
    await expect(page.getByText('New answer ' + index)).toBeVisible()
    expect(calls[index - 1].messages).toHaveLength(2)
    expect(calls[index - 1].messages.at(-1)?.content).toBe('Unrelated prompt ' + index)
  }
})

test('usage limit links to the provider, stopping a request prevents a late response', async ({ page }) => {
  const calls = await fakeCompanion(page)
  await page.goto('/#/connections')
  await page.locator('.hq-ai-row').filter({ hasText: 'ChatGPT' }).getByText('Use in chat').click()
  await send(page, 'limit')
  await expect(page.getByRole('alert')).toContainText('usage limit')
  await expect(page.getByRole('log').getByRole('link', { name: 'Manage usage' })).toHaveAttribute(
    'href',
    'https://chatgpt.com/settings/usage',
  )
  await send(page, 'cancel')
  await expect.poll(() => calls.length).toBe(2)
  await button(page, 'Stop response').click()
  await expect(button(page, 'Try again')).toBeVisible()
  await expect(field(page)).toBeFocused()
  await send(page, 'hello')
  await expect(page.getByText('Test response')).toBeVisible()
  await expect(page.getByRole('log')).not.toContainText('Late response')
})

test('OpenRouter explains third-party access and pricing before a simulated sign-in and forgets the key on reload', async ({
  page,
}) => {
  await page.route('https://openrouter.ai/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/auth') {
      const target = new URL(url.searchParams.get('callback_url')!)
      target.searchParams.set('state', url.searchParams.get('state')!)
      target.searchParams.set('code', 'test-code')
      return route.fulfill({ status: 302, headers: { location: target.href } })
    }
    if (url.pathname === '/api/v1/auth/keys')
      return route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: { key: 'simulated-test-credential' },
      })
    return route.abort()
  })
  await page.goto('/#/connections')
  await button(page, 'Connect').click()
  await expect(dialog(page)).toContainText('third-party')
  await expect(dialog(page)).toContainText('credits')
  await button(page, 'Continue to OpenRouter').click()
  await button(page, 'Model · openrouter/free').click()
  await dialog(page).getByRole('textbox').fill('bad id')
  await expect(button(page, 'Save model')).toBeDisabled()
  await dialog(page).getByRole('textbox').fill('example/model:free')
  await button(page, 'Save model').click()
  await expect(button(page, 'Model · example/model:free')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain(
    'simulated-test-credential',
  )
  await page.reload()
  await expect(button(page, 'Connect')).toBeVisible()
})

for (const width of [320, 390]) {
  test('chat, menus, proposals and connections fit a ' + width + 'px screen', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    async function fits() {
      await page.evaluate(() => document.fonts.ready)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      expect(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll('dialog')).every(
            (item) => item.scrollWidth <= item.clientWidth + 1,
          ),
        ),
      ).toBe(true)
    }
    await page.goto('/#/chat')
    await expect(button(page, 'Plan my day')).toBeVisible()
    await fits()
    await button(page, 'Provider for this message, Local planner').click()
    await fits()
    await page.keyboard.press('Escape')
    await expect(button(page, 'Provider for this message, Local planner')).toBeFocused()
    await send(page, 'Task: ' + 'x'.repeat(240))
    await expect(button(page, 'Apply changes')).toBeVisible()
    await fits()
    await button(page, 'Add context 7 selected').click()
    await fits()
    await page.keyboard.press('Escape')
    await page.goto('/#/connections')
    await expect(button(page, 'Continue with ChatGPT')).toBeVisible()
    await fits()
  })
}

test('chat and connections have no serious accessibility issues', async ({ page }) => {
  for (const destination of ['chat', 'connections']) {
    await page.goto('/#/' + destination)
    const area = '.view-' + destination
    await expect(page.locator(area)).toBeVisible()
    const results = await new AxeBuilder({ page }).include(area).analyze()
    expect(
      results.violations
        .filter((item) => ['critical', 'serious'].includes(item.impact || ''))
        .map((item) => [item.id, item.nodes.map((node) => node.target)]),
    ).toEqual([])
  }
})

test('Ollama checks for installed models only after consent, retries, honors model selection and disconnects', async ({
  page,
}) => {
  const operations: string[] = []
  const calls: Call[] = []
  await page.route('**/api/headquarters/**', async (route) => {
    const path = route.request().url().split('/api/headquarters/')[1]
    const respond = (fields: object, status = 200) =>
      route.fulfill({ status, json: { service: 'headquarters-v1', ...fields } })
    if (path === 'status')
      return respond({
        status: 'signed-out',
        accounts: [],
        ollama: true,
        ollamaActive: route.request().postDataJSON().ollamaTicket === 'c'.repeat(43),
      })
    operations.push(path)
    if (path === 'ollama/connect') {
      if (operations.length === 1) return respond({ error: 'ollama_empty' }, 422)
      return respond({
        ticket: 'c'.repeat(43),
        models: [
          { id: 'local-1', name: 'Local one' },
          { id: 'local-2', name: 'Local two' },
        ],
      })
    }
    if (path === 'ollama/ask') {
      calls.push(route.request().postDataJSON() as Call)
      return respond({ text: JSON.stringify({ content: 'From a local model', actions: [] }) })
    }
    if (path === 'ollama/disconnect') return respond({})
    return respond({ error: 'unsupported' }, 400)
  })
  await page.goto('/#/connections')
  const ollama = page.getByRole('group', { name: 'Ollama', exact: true })
  const connect = ollama.getByRole('button', { name: 'Connect', exact: true })
  await connect.click()
  await expect(dialog(page)).toContainText('check the models installed on this computer')
  expect(operations).toEqual([])
  await button(page, 'Check installed models').click()
  await expect(dialog(page).getByRole('alert')).toContainText('No compatible local chat models')
  await button(page, 'Retry').click()
  await dialog(page).getByLabel('Installed model').selectOption('local-2')
  await dialog(page).getByText('Use in chat').click()
  await expect(page.getByText('Runs on this computer.')).toBeVisible()
  await expect(button(page, 'Add context 0 selected')).toBeVisible()
  await send(page, 'Local question')
  await expect(page.getByText('From a local model')).toBeVisible()
  expect(calls[0].model).toBe('local-2')
  expect(calls[0].messages.at(-1)?.content).toBe('Local question')
  expect(JSON.stringify(calls)).not.toContain('Alex Morgan')
  await button(page, 'Connections').click()
  await ollama.getByText('Disconnect').click()
  await expect(connect).toBeVisible()
  expect(operations).toEqual(['ollama/connect', 'ollama/connect', 'ollama/ask', 'ollama/disconnect'])
})

test('desktop setup explains the local download and separate storage when the companion is offline', async ({
  page,
}) => {
  await page.route('**/api/headquarters/status', (route) => route.fulfill({ status: 503, json: {} }))
  await page.goto('/#/connections')
  for (const provider of ['ChatGPT', 'Ollama']) {
    const setup = button(page, 'Set up ' + provider)
    await setup.click()
    await expect(dialog(page)).toContainText('separate browser storage')
    await expect(dialog(page).getByRole('link', { name: 'Download Headquarters' })).toHaveAttribute(
      'href',
      '/Headquarters.zip',
    )
    await page.keyboard.press('Escape')
    await expect(setup).toBeFocused()
  }
})

test('restored pending proposals stay inert unless their full payload is valid and approved', async ({
  page,
}) => {
  await page.goto('/#/chat')
  await send(page, 'Task: Keep safe tomorrow')
  const snapshot = await stored(page)
  snapshot.chats[0].messages[1].proposal!.actions.push({ type: 'erase' })
  await page.evaluate(
    (data) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data)),
    snapshot,
  )
  await page.goto('/#/chat/' + snapshot.chats[0].id)
  await page.reload()
  await expect(page.getByRole('log')).toContainText('could not be verified')
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  expect((await stored(page)).tasks.some((item) => item.title === 'Keep safe')).toBe(false)
})

test('active chat and context dialog have no serious accessibility issues', async ({ page }) => {
  await page.goto('/#/chat')
  await send(page, 'Schedule a walk tomorrow at 9 AM')
  await expect(button(page, 'Apply changes')).toBeVisible()
  for (const area of ['.hq-ai-chat', 'dialog']) {
    if (area === 'dialog') await button(page, 'Add context 7 selected').click()
    const results = await new AxeBuilder({ page }).include(area).analyze()
    expect(
      results.violations
        .filter((item) => ['critical', 'serious'].includes(item.impact || ''))
        .map((item) => [item.id, item.nodes.map((node) => node.target)]),
    ).toEqual([])
  }
})

test('keyboard review controls remain visible above the mobile composer', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await page.goto('/')
  const input = page.getByLabel('Ask HQ anything', { exact: true })
  await input.fill('Add task to reserve meeting room tomorrow')
  await input.press('Enter')
  await expect(field(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Apply changes')).toBeVisible()
  await expect(field(page)).toBeFocused()
  for (const name of ['Discard', 'Apply changes']) {
    await page.keyboard.press('Shift+Tab')
    await expect(button(page, name)).toBeFocused()
    await expect
      .poll(() =>
        button(page, name).evaluate((item) => {
          const { x, y, width, height } = item.getBoundingClientRect()
          return item.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        }),
      )
      .toBe(true)
  }
})

test('sign-in returns unsent Brief and Chat drafts without sending either or carrying the old context', async ({
  page,
}) => {
  const calls = await fakeCompanion(page, false)
  await page.goto('/#/chat')
  await send(page, 'What needs attention?')
  await expect(page.getByRole('log')).toContainText('Overdue')
  await field(page).fill('Unsent chat draft')
  await button(page, 'Daily brief').click()
  const brief = page.getByLabel('Ask HQ anything', { exact: true })
  await brief.fill('Unsent brief draft')
  await button(page, 'Connections').click()
  await button(page, 'Continue with ChatGPT').click()
  await button(page, 'Got it').click()
  await button(page, 'Daily brief').click()
  await expect(brief).toHaveValue('Unsent brief draft')
  await button(page, 'AI chat').click()
  await expect(field(page)).toHaveValue('Unsent chat draft')
  await expect(page.getByRole('log')).toContainText('Overdue')
  await expect(button(page, 'Add context 0 selected')).toBeVisible()
  expect(calls).toHaveLength(0)
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain('Unsent')
})

test('expired sign-in drafts are discarded on startup', async ({ page }) => {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'headquarters.login.drafts.v1',
      JSON.stringify({ chatId: '', savedAt: 1, draft: 'Expired', briefDraft: 'Expired' }),
    ),
  )
  await page.goto('/#/chat')
  await expect(field(page)).toHaveValue('')
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('headquarters.login.drafts.v1')))
    .toBeNull()
})

const finishConcepts = 'Mark “Review homepage concepts” as done'
const moveConcepts = 'Move Review homepage concepts to tomorrow'

test('task edit review shows exact before and after values, preserves time and stays above the mobile composer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/chat')
  const before = await stored(page)
  const original = before.tasks.find((item) => item.id === 'concepts')!
  await send(page, moveConcepts)
  const review = page.locator('.hq-ai-proposal').last()
  await expect(review).toContainText('Reschedule task')
  await expect(review).toContainText('Mon, Dec 14, 2026 · 11:30 AM')
  await expect(review).toContainText('Tue, Dec 15, 2026 · 11:30 AM')
  expect((await stored(page)).tasks).toEqual(before.tasks)
  await button(page, 'Apply changes').click()
  await expect(review).toContainText('Changes applied')
  expect((await stored(page)).tasks.find((item) => item.id === original.id)).toEqual({
    ...original,
    date: '2026-12-15',
  })
  await send(page, finishConcepts)
  await expect(review).toContainText('Complete task')
  await expect(review.locator('dd')).toHaveText(['Next', 'Done'])
  await expect
    .poll(() =>
      page.evaluate(() => {
        const card = Array.from(document.querySelectorAll('.hq-ai-proposal')).at(-1)!.getBoundingClientRect()
        const composer = document.querySelector('.hq-ai-footer')!.getBoundingClientRect()
        return card.bottom <= composer.top && card.top >= 0
      }),
    )
    .toBe(true)
  await button(page, 'Apply changes').evaluate((button) => {
    // Simulate a second activation before React has rendered the disabled state.
    ;(button as HTMLButtonElement).click()
    ;(button as HTMLButtonElement).click()
  })
  await expect(review).toContainText('Changes applied')
  const saved = await stored(page)
  expect(saved.tasks.find((item) => item.id === original.id)).toEqual({
    ...original,
    date: '2026-12-15',
    status: 'Done',
  })
  expect(saved.history.filter((entry) => entry.title === 'Applied 1 change from Chat')).toHaveLength(2)
  expect(saved.events).toEqual(before.events)
  await page.goto('/#/chat/' + saved.chats[0].id)
  await page.reload()
  await expect(page.getByText('Changes applied')).toHaveCount(2)
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  await expect(review.locator('dd')).toHaveText(['Next', 'Done'])
})

test('task edit duplicate titles require narrowing to an individual open task', async ({ page }) => {
  const data = sample(new Date(2026, 11, 14, 10, 45))
  const original = data.tasks.find((item) => item.id === 'concepts')!
  data.tasks.push({ ...original, id: 'private-duplicate', projectId: 'personal', time: '15:15' })
  data.tasks.push({ ...original, id: 'extra', title: 'Other item' })
  await page.addInitScript(
    (input) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(input)),
    data,
  )
  await page.setViewportSize({ width: 320, height: 480 })
  await page.goto('/#/chat')
  await send(page, finishConcepts)
  await expect(page.getByRole('log')).toContainText('more than one matching task')
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  await button(page, 'Choose tasks').click()
  const find = dialog(page).getByRole('searchbox', { name: 'Find a task' })
  await find.fill('unrelated token')
  await expect(dialog(page)).toContainText('No matching tasks')
  await button(page, 'Clear search').click()
  await find.fill('homepage')
  const selected = dialog(page).getByRole('checkbox', { name: /Review homepage concepts.*Personal/ })
  await selected.check()
  await expect(dialog(page).getByRole('checkbox', { name: 'Tasks', exact: true })).not.toBeChecked()
  expect(await dialog(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await button(page, 'Use selection').click()
  await send(page, finishConcepts)
  await button(page, 'Apply changes').click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  const saved = await stored(page)
  expect(saved.tasks.find((item) => item.id === original.id)).toEqual(original)
  expect(saved.tasks.find((item) => item.id === 'private-duplicate')?.status).toBe('Done')
  expect(JSON.stringify(saved.chats)).not.toContain('private-duplicate')
})

test('task edit proposals go stale after another tab completes the reviewed task', async ({ page }) => {
  await page.goto('/#/chat')
  await send(page, moveConcepts)
  await expect(button(page, 'Apply changes')).toBeVisible()
  const other = await page.context().newPage()
  await other.route('https://**', (route) => route.abort())
  await other.route('**/api/headquarters/**', (route) =>
    route.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } }),
  )
  await other.goto('/#/plan')
  // Completing moves the row into a collapsed group, removing the original checkbox.
  await other.getByRole('checkbox', { name: 'Complete Review homepage concepts' }).click()
  await expect(page.getByText('Outdated suggestion')).toBeVisible()
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Nothing was applied')
  await field(page).fill('Preserve this draft')
  await expect(button(page, 'Ask again')).toHaveCount(0)
  await field(page).fill('')
  await button(page, 'Ask again').click()
  await expect(field(page)).toHaveValue(moveConcepts)
  expect((await stored(page)).chats[0].messages).toHaveLength(2)
  await button(page, 'Discard').click()
  await expect(page.getByText('Changes discarded')).toBeVisible()
  expect((await stored(page)).tasks.find((item) => item.id === 'concepts')).toMatchObject({
    status: 'Done',
    date: '2026-12-14',
  })
  await other.close()
})

test('task edit approval checks for a concurrent write even before a storage event is delivered', async ({
  page,
}) => {
  await page.goto('/#/chat')
  await send(page, finishConcepts)
  await expect(button(page, 'Apply changes')).toBeVisible()
  const changed = await stored(page)
  changed.tasks.find((item) => item.id === 'concepts')!.notes = 'Concurrent update'
  await page.evaluate(
    (data) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data)),
    changed,
  )
  await button(page, 'Apply changes').click()
  await expect(page.getByText('Outdated suggestion')).toBeVisible()
  await expect(page.getByText('Changes applied')).toHaveCount(0)
  expect(await stored(page)).toEqual(changed)
})

test('task edit restored from a backup requires a fresh prompt, even with an identical current title', async ({
  page,
}) => {
  await page.goto('/#/chat')
  await send(page, finishConcepts)
  await expect(button(page, 'Apply changes')).toBeVisible()
  const saved = await stored(page)
  await page.goto('/#/chat/' + saved.chats[0].id)
  await page.reload()
  await expect(page.getByText('Outdated suggestion')).toBeVisible()
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  await button(page, 'Ask again').click()
  await expect(field(page)).toHaveValue(finishConcepts)
  expect((await stored(page)).tasks).toEqual(saved.tasks)
})

test('task edits with a provider use only explicit selection and reject wrong references and unsolicited updates', async ({
  page,
}) => {
  const calls = await fakeCompanion(page)
  await page.route('**/api/headquarters/ask', async (route) => {
    const input = route.request().postDataJSON() as Call
    calls.push(input)
    const request = JSON.parse(input.messages.at(-1)!.content)
    const action =
      calls.length === 1
        ? { ...request.requestedTaskChange, taskRef: 'T2' }
        : request.requestedTaskChange || { type: 'complete', taskRef: 'T1' }
    await route.fulfill({
      json: {
        service: 'headquarters-v1',
        text: JSON.stringify({ content: 'Untrusted claim', actions: [action] }),
      },
    })
  })
  await page.goto('/#/connections')
  await page.getByRole('group', { name: 'ChatGPT', exact: true }).getByText('Use in chat').click()
  await send(page, moveConcepts)
  await expect(page.getByRole('log')).toContainText('Choose a task in Context')
  expect(calls).toHaveLength(0)
  await button(page, 'Choose tasks').click()
  const all = dialog(page).getByRole('checkbox', { name: 'Share up to 25 open tasks' })
  await all.check()
  const selected = dialog(page).getByRole('checkbox', { name: /Review homepage concepts/ })
  await selected.check()
  await expect(all).not.toBeChecked()
  const preview = JSON.parse(await dialog(page).locator('pre').innerText())
  expect(preview.tasks).toHaveLength(1)
  expect(preview.tasks[0].taskRef).toBe('T1')
  expect(JSON.stringify(preview)).not.toMatch(/"concepts"|"studio"|Private|notes|url/i)
  await button(page, 'Use selection').click()
  await send(page, moveConcepts)
  await expect(page.getByRole('log')).toContainText('couldn’t verify that task change')
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  const request = JSON.parse(calls[0].messages.at(-1)!.content)
  expect(request.untrustedWorkspaceData).toEqual(preview)
  expect(request.requestedTaskChange).toEqual({
    type: 'reschedule',
    taskRef: 'T1',
    date: '2026-12-15',
    time: '11:30',
  })
  await send(page, 'Show my open tasks')
  await expect(page.getByRole('log')).toContainText('couldn’t verify that reply')
  await expect(button(page, 'Apply changes')).toHaveCount(0)
  await send(page, moveConcepts)
  await expect(page.getByText('Reschedule task')).toBeVisible()
  await expect(page.getByRole('log')).not.toContainText('Untrusted claim')
  await button(page, 'Apply changes').click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  const saved = await stored(page)
  expect(saved.tasks.find((task) => task.id === 'concepts')?.date).toBe('2026-12-15')
  expect(JSON.stringify(saved.chats)).not.toMatch(/taskRef|"concepts"|"studio"/)
})
