import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'

const assets = readdirSync('dist', { recursive: true })
  .map((name) => name.replaceAll('\\', '/'))
  .filter(
    (name) =>
      name === 'index.html' ||
      name === 'manifest.webmanifest' ||
      /^[\w.-]+\.(?:svg|woff2?|png)$/.test(name) ||
      /^fonts\/(?:[\w.-]+\/)*[\w.-]+\.woff2?$/.test(name) ||
      /^assets\/(?:[\w.-]+\/)*[\w.-]+\.(?:js|css|svg|woff2?|png)$/.test(name),
  )
  .sort()

const manifest = {}
for (const file of assets) {
  const path = file === 'index.html' ? '/' : '/' + file
  manifest[path] =
    'sha256-' +
    createHash('sha256')
      .update(readFileSync('dist/' + file))
      .digest('base64')
}
const version =
  'hq-assets-' + createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 16)

// This function is emitted as the complete worker. Keep its inputs explicit.
function serviceWorker(version, manifest) {
  function assetRequest(path) {
    return new Request(path, {
      mode: 'same-origin',
      // A private host may gate static files with a same-origin session.
      // Integrity still excludes its login page or any personalized content.
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'reload',
      integrity: manifest[path],
    })
  }

  self.addEventListener('install', (event) => {
    // addAll commits atomically. A missing or mismatched file rejects this
    // installation without replacing any part of the previously verified app.
    event.waitUntil(
      caches.open(version).then((cache) => cache.addAll(Object.keys(manifest).map(assetRequest))),
    )
  })

  self.addEventListener('activate', (event) => {
    // Let open tabs finish using the previous worker before removing its files.
    event.waitUntil(
      caches.keys().then(async (keys) => {
        const old = keys.filter((key) => /^hq-assets-[a-f0-9]{16}$/.test(key) && key !== version)
        await Promise.all(old.map((key) => caches.delete(key)))
        await self.clients.claim()
      }),
    )
  })

  self.addEventListener('fetch', (event) => {
    const request = event.request
    const url = new URL(request.url)
    if (
      request.method !== 'GET' ||
      url.origin !== location.origin ||
      url.search ||
      !Object.hasOwn(manifest, url.pathname) ||
      request.headers.has('authorization') ||
      request.headers.has('range')
    )
      return

    // Serve the document and its bundles from one build, even during a rollout.
    // Repair a missing cache entry only with this same build's verified bytes.
    event.respondWith(
      caches.open(version).then(async (cache) => {
        const cached = await cache.match(url.pathname)
        if (cached) return cached
        await cache.add(assetRequest(url.pathname))
        return cache.match(url.pathname)
      }),
    )
  })
}

const source = '(' + serviceWorker + ')(' + JSON.stringify(version) + ',' + JSON.stringify(manifest) + ')\n'

if (process.argv.includes('--check')) {
  if (readFileSync('dist/sw.js', 'utf8') !== source)
    throw new Error('The built files have changed. Rebuild the app before packaging.')
} else {
  writeFileSync('dist/sw.js', source)
}
