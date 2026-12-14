// After npm run build, set CHROMIUM_PATH to an installed Chromium or
// HQ_TEST_WEBKIT=1 to exercise the same flow in Playwright WebKit.
// The real desktop companion and renderer use two isolated browser contexts.
// Only the native navigation delegate and provider sites are simulated.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp } from 'node:fs/promises'
import test from 'node:test'
import { chromium, webkit } from 'playwright'
import { desktopSession } from '../desktop.mjs'
import { fixture } from './fixture.mjs'

const useWebKit = process.env.HQ_TEST_WEBKIT === '1'

test(
  'Mac onboarding returns browser authorization to the original private app window',
  { timeout: useWebKit ? 90000 : 45000 },
  async (t) => {
    const desktop = desktopSession()
    const app = await fixture(t, { desktop })
    await cp(new URL('../../dist/', import.meta.url), app.dist, { recursive: true })

    const browser = useWebKit
      ? await webkit.launch({ executablePath: webkit.executablePath() })
      : await chromium.launch({
          executablePath: process.env.CHROMIUM_PATH || undefined,
          args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
        })
    t.after(() => browser.close())
    const client = await browser.newContext({ userAgent: 'HeadquartersMac/1' })
    const system = await browser.newContext()
    const page = await client.newPage()
    const tab = await system.newPage()
    const errors = []
    for (const context of [client, system]) {
      context.setDefaultTimeout(useWebKit ? 16000 : 9000)
      context.on('page', () => errors.push('unexpected tab'))
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url())
        if (url.origin === app.origin) return route.continue()
        errors.push('unexpected external navigation to ' + url.origin)
        return route.abort()
      })
    }
    page.on('pageerror', (error) => errors.push(error.message))
    const handoff = app.origin + '/desktop/open/'
    // WKWebView cancels this navigation and hands the URL to the default browser.
    // Returning 204 keeps the app in the current document just as that delegate does.
    await page.route(handoff + '*', (route) => route.fulfill({ status: 204 }))
    const button = (name) => page.getByRole('button', { name, exact: true })
    const provider = (name) => page.getByRole('group', { name, exact: true })
    const get = (url) => system.request.get(url, { maxRedirects: 0 })
    const name = 'Local profile only'
    async function authorize(service) {
      const opened = page.waitForRequest(handoff + '*')
      if (service === 'ChatGPT') await button('Continue with ChatGPT').click()
      else {
        await provider(service).getByRole('button', { name: 'Connect', exact: true }).click()
        await button('Continue to OpenRouter').click()
      }
      const url = (await opened).url()
      await button('Cancel sign-in').waitFor()
      const response = await get(url)
      assert.equal(response.status(), 303)
      assert.equal((await get(url)).status(), 403)
      const consent = new URL(response.headers().location)
      assert.equal(
        consent.origin,
        service === 'ChatGPT' ? 'https://auth.openai.com' : 'https://openrouter.ai',
      )
      assert.equal(consent.searchParams.get('code_challenge_method'), 'S256')
      assert.ok(![...consent.searchParams.values()].some((value) => value.includes(name)))
      const callback = new URL(
        consent.searchParams.get(service === 'ChatGPT' ? 'redirect_uri' : 'callback_url'),
      )
      assert.equal(callback.origin, app.origin)
      callback.searchParams.set('state', consent.searchParams.get('state'))
      callback.searchParams.set('code', 'test-code')
      if (service === 'ChatGPT') {
        app.mock.auth = consent.searchParams
        callback.searchParams.set('client_id', 'oaiapp_a')
      }
      return { callback, consent }
    }

    async function finish(service, callback) {
      const result = await tab.goto(callback.href)
      assert.equal(result.status(), 200)
      assert.equal(tab.url(), app.origin + '/desktop/return')
      assert.deepEqual(await system.cookies(), [])
      assert.equal(await tab.evaluate(() => localStorage.length + sessionStorage.length), 0)
      if (service === 'ChatGPT') await button('Got it').click()
      await provider(service).getByRole('status').filter({ hasText: 'Selected' }).waitFor()
      assert.equal(page.url(), app.origin + '/')
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')))
      assert.equal(saved.setupStep, 'provider')
      assert.equal(saved.profile.name, name)
      assert.equal(saved.sample, false)
      assert.deepEqual(saved.chats, [])
      const storage = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))
      assert.doesNotMatch(storage, /headquarters\.oauth|temporary-synthetic-key|access-a|refresh-a|test-code/)
      assert.equal((await get(callback.href)).status(), 403)
    }

    // A no-referrer policy on a same-origin POST can send Origin: null in
    // WebKit. The companion must still require the exact loopback origin.
    const ready = page.waitForResponse(app.origin + '/api/headquarters/status')
    await page.goto(app.origin + desktop.entry)
    const status = await ready
    assert.equal(await status.request().headerValue('origin'), app.origin)
    assert.equal(status.status(), 200)
    assert.equal(page.url(), app.origin + '/')
    assert.equal((await get(app.origin + desktop.entry)).status(), 403)
    assert.equal((await get(app.origin)).status(), 403)
    assert.equal(await page.evaluate(() => document.cookie), '')
    await page.getByLabel(/Display name/).fill(name)
    await button('Continue').click()
    const cancelled = await authorize('ChatGPT')
    const discarded = page.waitForResponse(app.origin + '/api/headquarters/desktop/cancel')
    await button('Cancel sign-in').click()
    assert.equal((await discarded).status(), 200)
    assert.equal((await get(cancelled.callback.href)).status(), 403)
    await provider('Local planner').getByRole('status').filter({ hasText: 'Selected' }).waitFor()

    const chatgpt = await authorize('ChatGPT')
    await finish('ChatGPT', chatgpt.callback)
    const router = await authorize('OpenRouter')
    let exchanges = 0
    await page.route('https://openrouter.ai/api/v1/auth/keys', async (route) => {
      const data = route.request().postDataJSON()
      assert.equal(data.code, 'test-code')
      assert.equal(
        createHash('sha256').update(data.code_verifier).digest('base64url'),
        router.consent.searchParams.get('code_challenge'),
      )
      exchanges++
      return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': app.origin },
        json: { key: 'temporary-synthetic-key' },
      })
    })
    await finish('OpenRouter', router.callback)
    assert.equal(exchanges, 1)
    assert.equal(app.mock.request, undefined)
    assert.deepEqual(errors, [])
  },
)
