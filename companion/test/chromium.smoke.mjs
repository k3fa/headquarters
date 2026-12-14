// Optional development smoke test. All provider requests are synthetic.
// Run with CHROMIUM_PATH=/path/to/chromium node --test companion/test/chromium.smoke.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { cp, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixture.mjs'
import { localDaemon } from './local-daemon.mjs'

async function syntheticBrowser(t, app) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const problems = []
  page.on('pageerror', (error) => problems.push(error.message))
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === app.origin && url.pathname === '/auth/start') {
      const start = await route.fetch({ maxRedirects: 0 })
      assert.equal(start.status(), 303)
      const target = new URL(start.headers().location)
      assert.equal(target.origin, 'https://auth.openai.com')
      app.mock.auth = target.searchParams
      const stub = 'https://auth.openai.com/simulated-consent'
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<meta http-equiv="refresh" content="0;url=' + stub + '">',
      })
    }
    if (url.origin === app.origin) return route.continue()
    if (url.href === 'https://auth.openai.com/simulated-consent') {
      const callback = new URL(app.mock.auth.get('redirect_uri'))
      callback.search = new URLSearchParams({
        state: app.mock.auth.get('state'),
        client_id: 'oaiapp_a',
        code: 'test-code',
      })
      return route.fulfill({ status: 302, headers: { Location: callback.href } })
    }
    if (url.origin === 'https://openrouter.ai') {
      if (url.pathname === '/auth') {
        const callback = new URL(url.searchParams.get('callback_url'))
        callback.search = new URLSearchParams({ state: url.searchParams.get('state'), code: 'test-code' })
        return route.fulfill({ status: 302, headers: { Location: callback.href } })
      }
      const headers = { 'Access-Control-Allow-Origin': app.origin }
      if (url.pathname === '/api/v1/auth/keys') {
        return route.fulfill({ headers, json: { key: 'temporary-synthetic-key' } })
      }
      if (url.pathname === '/api/v1/chat/completions') {
        assert.equal(req.headers().authorization, 'Bearer temporary-synthetic-key')
        return route.fulfill({ headers, json: { choices: [{ message: { content: 'ok' } }] } })
      }
    }
    problems.push('Unexpected request ' + url.origin)
    return route.abort()
  })

  page.setDefaultTimeout(6500)
  return { page, problems }
}

test(
  'real browser navigation through both synthetic providers with loopback CSP',
  { timeout: 30_000 },
  async (t) => {
    const app = await fixture(t)
    // Compile the provider's full module graph, including the native bridge,
    // independently of the React shell and without using a production issuer.
    await build({
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: {
        outDir: app.dist,
        emptyOutDir: false,
        lib: {
          entry: fileURLToPath(new URL('../../src/providers/index.ts', import.meta.url)),
          formats: ['es'],
          fileName: () => 'providers.js',
        },
      },
    })
    await writeFile(
      join(app.dist, 'main.js'),
      [
        "import * as provider from './providers.js'",
        'window.provider = provider',
        'window.result = await provider.finishProviderLogin()',
        'window.statusResult = await provider.getProviderStatus()',
      ].join('\n'),
    )
    await writeFile(
      join(app.dist, 'index.html'),
      '<!doctype html><script type="module" src="/main.js"></script>',
    )
    const { page, problems } = await syntheticBrowser(t, app)
    await page.goto(app.origin + '/#connections')
    await page.waitForFunction(() => window.statusResult?.chatgpt === 'signed-out')
    for (const provider of ['chatgpt', 'openrouter']) {
      await page.evaluate((id) => {
        void window.provider.connectProvider(id)
      }, provider)
      await page.waitForFunction(
        (id) => window.result === id && window.statusResult?.[id] === 'ready',
        provider,
        { timeout: 8500 },
      )
      assert.equal(page.url(), app.origin + '/#connections')
      const answer = await page.evaluate(
        (id) => window.provider.askProvider(id, [{ role: 'user', content: 'Hello' }]),
        provider,
      )
      assert.equal(answer, provider === 'chatgpt' ? 'All set ✅' : 'ok')
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0])
    }
    await page.reload()
    await page.waitForFunction(() => Boolean(window.statusResult))
    const state = await page.evaluate(() => window.statusResult)
    assert.equal(state.chatgpt, 'ready')
    assert.equal(state.openrouter, 'signed-out')
    assert.deepEqual(problems, [])
  },
)

test(
  'built Headquarters connections, model picker and scoped chat with the production service worker',
  {
    timeout: 30_000,
    skip: process.env.HQ_DIST_SMOKE !== '1',
  },
  async (t) => {
    const daemon = await localDaemon(t)
    const app = await fixture(t, { ollama: daemon.ollama })
    await cp(new URL('../../dist/', import.meta.url), app.dist, { recursive: true })
    const { page, problems } = await syntheticBrowser(t, app)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.goto(app.origin)
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
    await button('Skip setup').click()
    await button('Connections').click()
    await button('Continue with ChatGPT').click()
    await button('Got it').click()
    await button('Model · Automatic').click()
    await page.getByRole('combobox').selectOption('another')
    await button('Save model').click()
    await button('Open chat').click()
    await page.getByRole('textbox', { name: 'Message' }).fill('Synthetic test only')
    await button('Send message').click()
    await page.getByText('All set ✅', { exact: true }).waitFor()
    assert.equal(app.mock.request.model, 'another')
    assert.deepEqual(app.mock.request.input, [{ role: 'user', content: 'Synthetic test only' }])
    await page.goto(app.origin + '/#/connections')
    await page.getByRole('group', { name: 'OpenRouter' }).getByRole('button', { name: 'Connect' }).click()
    await button('Continue to OpenRouter').click()
    await button('Open chat').click()
    await page.getByRole('textbox', { name: 'Message' }).fill('Synthetic router request')
    await button('Send message').click()
    await page.getByText('ok', { exact: true }).waitFor()
    await page.goto(app.origin + '/#/connections')
    await button('Disconnect').click()
    await button('Manage').click()
    await button('Disconnect').click()
    await button('Continue with ChatGPT').waitFor()
    assert.equal(app.mock.revocations, 1)
    await page.getByRole('group', { name: 'Ollama' }).getByRole('button', { name: 'Connect' }).click()
    assert.deepEqual(daemon.calls, [])
    await button('Check installed models').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Use in chat' }).click()
    await page.getByRole('textbox', { name: 'Message' }).fill('Synthetic local request')
    await button('Send message').click()
    await page.getByText('Local synthetic reply', { exact: true }).waitFor()
    assert.equal(daemon.calls.at(-1).path, '/api/chat')
    assert.equal(daemon.calls.at(-1).body.messages.at(-1).content, 'Synthetic local request')
    await page.goto(app.origin + '/#/connections')
    await page.getByRole('group', { name: 'Ollama' }).getByRole('button', { name: 'Disconnect' }).click()
    await page.getByRole('group', { name: 'Ollama' }).getByRole('button', { name: 'Connect' }).waitFor()
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    assert.doesNotMatch(storage, /temporary-synthetic-key|access-a|refresh-a|auth\/callback|code_verifier/)
    assert.deepEqual(problems, [])
  },
)
