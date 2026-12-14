import { test, expect, type Page } from '@playwright/test'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace(), serviceWorkers: 'allow' })

async function openWorkspace(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  await expect(page.getByRole('heading', { name: 'Today’s priorities' })).toBeVisible()
}

async function cacheKeys(page: Page) {
  return page.evaluate(async () => {
    const all = await caches.keys()
    return (
      await Promise.all(all.map(async (key) => (await (await caches.open(key)).keys()).map((req) => req.url)))
    )
      .flat()
      .sort()
  })
}

// Changing only the script URL starts a genuine browser update without replacing
// the server's files or taking control away from the currently open tabs.
async function installCandidate(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/sw.js?candidate')
    const worker = registration.installing ?? registration.waiting
    if (!worker) return 'missing'
    return new Promise<string>((resolve) => {
      const check = () => {
        if (worker.state !== 'installing' && worker.state !== 'parsed') resolve(worker.state)
      }
      worker.addEventListener('statechange', check)
      check()
    })
  })
}

test('PWA opens offline, supports local planning, never caches provider responses', async ({
  page,
  context,
}) => {
  await openWorkspace(page)
  const names = await cacheKeys(page)
  expect(names.some((n) => n.includes('manifest.webmanifest'))).toBeTruthy()
  expect(names.some((n) => n.includes('calendar.worker'))).toBeTruthy()
  expect(names.filter((n) => /\?|\/api\/|\/auth\/|\.zip/.test(n))).toEqual([])
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Today’s priorities' })).toBeVisible()
  await page.getByLabel('Ask HQ anything').fill('Add a task called Buy herbs tomorrow')
  await page.getByLabel('Ask HQ anything').press('Enter')
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue(
    'Add a task called Buy herbs tomorrow',
  )
  await page.getByRole('button', { name: 'Send message' }).click()
  await page.getByRole('button', { name: /^Apply/ }).click()
  await page.reload()
  await page.getByRole('button', { name: 'Work plan', exact: true }).click()
  await expect(page.getByText('Buy herbs', { exact: true })).toBeVisible()
  const served = await page.evaluate(async () => {
    const probes: [string, RequestInit?][] = [
      ['/?code=fake'],
      ['/?hq_callback=example'],
      ['/auth/callback?code=fake'],
      ['/api/headquarters/status'],
      ['/manifest.webmanifest?preview=1'],
      ['/Headquarters.zip'],
      ['/assets/unrelated.js'],
      ['/', { headers: { Authorization: 'Bearer synthetic' } }],
      ['/manifest.webmanifest', { headers: { Authorization: 'Bearer synthetic' } }],
      ['/manifest.webmanifest', { headers: { Range: 'bytes=0-5' } }],
      ['/', { method: 'POST' }],
      ['/', { method: 'HEAD' }],
    ]
    return Promise.all(
      probes.map(([url, init]) =>
        fetch(url, { ...init, cache: 'no-store' }).then(
          () => url,
          () => null,
        ),
      ),
    )
  })
  expect(served.filter(Boolean)).toEqual([])
  expect(await cacheKeys(page)).toEqual(names)
  await context.setOffline(false)
})

for (const status of [503, 200]) {
  test(`active worker keeps a usable app when the server returns ${status === 503 ? '503' : 'another build’s HTML'}`, async ({
    page,
    context,
  }) => {
    await openWorkspace(page)
    const main = await page.locator('script[type=module]').first().getAttribute('src')
    await context.route('**/', (route) =>
      route.fulfill({
        status,
        contentType: 'text/html',
        body: '<!doctype html><script type="module" src="/assets/unavailable.js"></script>',
      }),
    )
    const response = await page.reload()
    expect(response?.fromServiceWorker()).toBe(true)
    expect(response?.status()).toBe(200)
    expect(await page.locator('script[type=module]').first().getAttribute('src')).toBe(main)
    await expect(page.getByRole('heading', { name: 'Today’s priorities' })).toBeVisible()
  })
}

for (const fault of ['different shell', 'HTML stylesheet', 'changed stylesheet', 'redirect', '503']) {
  test(`partial update leaves the installed app intact (${fault})`, async ({ page, context }) => {
    await openWorkspace(page)
    const names = await cacheKeys(page)
    const target = names.find((url) => url.endsWith(fault === 'different shell' ? '/' : '.css'))!
    let intercepted = false
    await context.route(target, (route) => {
      if (!route.request().serviceWorker()) return route.continue()
      intercepted = true
      if (fault === 'redirect')
        return route.fulfill({ status: 302, headers: { location: '/manifest.webmanifest' } })
      if (fault === '503') return route.fulfill({ status: 503 })
      if (fault === 'changed stylesheet')
        return route.fulfill({ contentType: 'text/css', body: 'body{display:none}' })
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Other build</title>' })
    })
    const state = await installCandidate(page)
    expect(intercepted).toBe(true)
    expect(state).toBe('redundant')
    expect(await cacheKeys(page)).toEqual(names)
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Today’s priorities' })).toBeVisible()
  })
}

test('a verified update waits until both old tabs close and then works offline', async ({
  page,
  context,
}) => {
  await openWorkspace(page)
  const other = await context.newPage()
  await openWorkspace(other)
  expect(await installCandidate(page)).toBe('installed')
  await page.close()
  const state = await other.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    return [navigator.serviceWorker.controller?.scriptURL, registration.waiting?.scriptURL]
  })
  expect(state).toEqual([expect.stringMatching(/\/sw\.js$/), expect.stringMatching(/\/sw\.js\?candidate$/)])
  await context.setOffline(true)
  await other.close()
  const reopened = await context.newPage()
  await openWorkspace(reopened)
  expect(await reopened.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(state[1])
})

test('a missing cached asset is repaired only from the same release', async ({ page, context }) => {
  await openWorkspace(page)
  const keys = await cacheKeys(page)
  const target = keys.find((url) => url.endsWith('.css'))!
  const deleted = await page.evaluate(async (url) => {
    const [key] = await caches.keys()
    return (await caches.open(key)).delete(url)
  }, target)
  expect(deleted).toBe(true)
  const load = () =>
    page.evaluate(
      (url) =>
        fetch(url).then(
          (r) => r.ok,
          () => false,
        ),
      target,
    )
  await context.route(target, (route) =>
    route.fulfill({ contentType: 'text/css', body: 'body{display:none}' }),
  )
  expect(await load()).toBe(false)
  expect(await cacheKeys(page)).not.toContain(target)
  await context.unroute(target)
  expect(await load()).toBe(true)
  expect(await cacheKeys(page)).toEqual(keys)
  await context.setOffline(true)
  expect(await load()).toBe(true)
})

test('private hosting can gate static files with a cookie without storing it', async ({ page, context }) => {
  await openWorkspace(page)
  await context.addCookies([{ name: 'host', value: 'synthetic-owner', url: page.url(), httpOnly: true }])
  const fetched: string[] = []
  await context.route('**/*.woff2', async (route) => {
    const request = route.request()
    if (!request.serviceWorker()) return route.continue()
    if ((await request.headerValue('cookie')) !== 'host=synthetic-owner')
      return route.fulfill({ status: 403 })
    fetched.push(new URL(request.url()).pathname)
    return route.continue()
  })
  expect(await installCandidate(page)).toBe('installed')
  expect(fetched).toEqual(expect.arrayContaining(['/inter.woff2', '/source-serif.woff2']))
  const stored = await page.evaluate(async () => {
    const [key] = await caches.keys()
    const cache = await caches.open(key)
    const requests = await cache.keys()
    return requests.some((req) => req.headers.has('cookie') || req.headers.has('authorization'))
  })
  expect(stored).toBe(false)
})
