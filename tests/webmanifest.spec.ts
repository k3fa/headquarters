import { chromium, expect, test } from '@playwright/test'
import { sampleWorkspace } from './sampleWorkspace'

test('a private host can serve the install manifest and icons on the first visit', async ({
  baseURL,
  launchOptions,
}) => {
  // Ordinary test contexts are incognito, which Chromium always reports as an
  // installation error. An empty path creates a disposable, isolated profile.
  // Check eligibility only. Never invoke an installation prompt.
  const root = new URL('/', baseURL).href
  const profile = await chromium.launchPersistentContext('', {
    ...launchOptions,
    headless: true,
    serviceWorkers: 'block',
  })
  try {
    await profile.addCookies([{ name: 'host', value: 'synthetic-owner', url: root, httpOnly: true }])
    await profile.route('**/*', async (route) => {
      const request = route.request()
      if (!request.url().startsWith(root)) return route.abort()
      if ((await request.headerValue('cookie')) !== 'host=synthetic-owner')
        return route.fulfill({ status: 403 })
      return route.continue()
    })
    const page = profile.pages()[0]
    await page.goto(root)
    const session = await profile.newCDPSession(page)
    const { manifest, errors, url } = await session.send('Page.getAppManifest')
    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors')
    expect(installabilityErrors).toEqual([])
    expect(errors).toEqual([])
    expect(url).toBe(root + 'manifest.webmanifest')
    expect(manifest).toMatchObject({ name: 'Headquarters', id: root, scope: root, startUrl: root })
    const assets = await page.evaluate(async (url) => {
      const response = await fetch(url)
      const { display, icons } = await response.json()
      const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!
      const decoded = []
      for (const icon of [...icons, { src: touch.href, sizes: '180x180', purpose: 'apple-touch-icon' }]) {
        const image = await fetch(icon.src)
        const blob = await image.blob()
        const bitmap = await createImageBitmap(blob)
        decoded.push({
          type: blob.type,
          size: bitmap.width + 'x' + bitmap.height,
          declared: icon.sizes,
          purpose: icon.purpose,
        })
        bitmap.close()
      }
      return { mime: response.headers.get('content-type'), display, decoded }
    }, url)
    expect(assets.mime).toMatch(/^application\/manifest\+json(;|$)/)
    expect(assets.display).toBe('standalone')
    for (const icon of assets.decoded) {
      expect(icon.type).toBe('image/png')
      expect(icon.size).toBe(icon.declared)
    }
    expect(assets.decoded.map((icon) => icon.purpose + ' ' + icon.size)).toEqual(
      expect.arrayContaining(['any 192x192', 'any 512x512', 'maskable 512x512', 'apple-touch-icon 180x180']),
    )
  } finally {
    await profile.close()
  }
})

test.use({ storageState: sampleWorkspace(), serviceWorkers: 'allow' })

test('every parsed app shortcut opens its intended section from a closed app offline', async ({
  context,
  page,
}) => {
  await page.goto('/')
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  const session = await context.newCDPSession(page)
  const { manifest } = await session.send('Page.getAppManifest')
  const shortcuts = manifest.shortcuts ?? []
  expect(shortcuts.map((item) => item.name)).toEqual(
    expect.arrayContaining(['AI chat', 'Calendar', 'Work plan']),
  )
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)
  expect(manifest.scope).toBe(scope)
  await page.close()
  await context.setOffline(true)
  for (const shortcut of shortcuts) {
    expect(shortcut.url.startsWith(scope)).toBe(true)
    const cold = await context.newPage()
    const response = await cold.goto(shortcut.url)
    expect(response?.fromServiceWorker()).toBe(true)
    await expect(cold.getByRole('main')).toBeVisible()
    await expect(cold).toHaveTitle(shortcut.name + ' · Headquarters')
    await cold.close()
  }
})
