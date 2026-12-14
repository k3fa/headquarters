import { expect, test, type Page, type Route } from '@playwright/test'
import { empty } from '../src/sample'
import type { Connection, SyncedItem, SyncKind } from '../src/sync/types'

type Provider = 'google' | 'microsoft'
type Grant = { provider: Provider; services: SyncKind[]; accountId?: string }
type Read = { accountId: string; kind: SyncKind; cursor: string }
const accountId = '11111111-1111-4111-8111-111111111111'
const wrongId = '22222222-2222-4222-8222-222222222222'
const label = 'Synthetic account'
const service = 'headquarters-v1'
const token = 'Simulated secret that belongs only to the companion'
const bodyText = 'The fictional museum changed its opening times.'
const privateProfile = 'Local workspace fixture'
const dialog = (page: Page) => page.getByRole('dialog')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const row = (page: Page) => page.getByRole('button', { name: /Synthetic account/ })
const providers: Provider[] = ['google', 'microsoft']

async function mock(page: Page, enabled: Provider[] = providers, setup = false) {
  const workspace = empty()
  workspace.profile.name = privateProfile
  if (setup) workspace.setupStep = 'data'
  await page.addInitScript((data) => {
    const key = 'headquarters.workspace.v1'
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
  }, workspace)
  const state = {
    mode: 'success' as 'success' | 'denied' | 'wrong' | 'pending' | 'narrow',
    expire: false,
    starts: [] as Grant[],
    reads: [] as Read[],
    canceled: [] as string[],
    removed: [] as string[],
    unexpected: [] as string[],
  }
  const result = (route: Route, json: object, status = 200) =>
    route.fulfill({ json: { service, ...json }, status })
  await page.route('https://**', (route) => {
    state.unexpected.push('remote')
    return route.abort()
  })
  await page.route('**/api/headquarters/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/headquarters/'.length)
    const payload = request.postDataJSON()
    expect(request.method()).toBe('POST')
    expect(request.headers()['x-headquarters']).toBe(service)
    for (const privateData of [token, bodyText, privateProfile])
      expect(request.postData()).not.toContain(privateData)
    const current = state.starts.at(-1)
    const id = String(state.starts.length).repeat(43)
    switch (path) {
      case 'status':
        return result(route, { status: 'signed-out', accounts: [], ollama: true, sourceProviders: enabled })
      case 'sources/start':
        expect(enabled).toContain(payload.provider)
        state.starts.push(payload)
        return result(route, { id: String(state.starts.length).repeat(43) })
      case 'sources/poll':
        expect(payload).toEqual({ id })
        if (state.mode === 'pending') return result(route, { pending: true })
        if (state.mode === 'denied') return result(route, { error: 'denied' }, 403)
        return result(route, {
          account: {
            provider: current?.provider,
            id: state.mode === 'wrong' ? wrongId : accountId,
            label,
            services: state.mode === 'narrow' ? ['mail'] : current?.services,
            // Even if a companion accidentally sends an extra property, it
            // must not get copied to the connection or the main workspace.
            access_token: token,
          },
        })
      case 'sources/cancel':
        state.canceled.push(payload.id)
        return result(route, {})
      case 'sources/disconnect':
        state.removed.push(payload.accountId)
        return result(route, {})
      case 'sources/page': {
        state.reads.push(payload)
        if (state.expire) return result(route, { error: 'expired' }, 401)
        const at = Date.now() - 30000
        if (payload.kind === 'calendar')
          return result(route, {
            items: [
              {
                id: 'same',
                title: 'Exhibition walkthrough',
                at,
                end: at + 60 * 60000,
                calendar: 'Exhibitions',
                allDay: false,
                location: 'West wing',
              },
            ],
            next: '',
          })
        if (payload.kind === 'drive')
          return result(route, {
            items: [{ id: 'same', title: 'Venue notes.pdf', at, folder: 'Archive' }],
            next: '',
          })
        return result(route, {
          items: [
            {
              id: payload.cursor ? 'archive' : 'same',
              title: payload.cursor ? 'Original schedule' : 'Opening times',
              at,
              text: bodyText,
              from: 'Fixture',
              unread: true,
              mailbox: payload.cursor ? 'Archive' : 'Inbox',
            },
          ],
          next: payload.cursor ? '' : 'sealed-page',
        })
      }
      default:
        state.unexpected.push(path)
        return route.abort()
    }
  })
  await page.goto(setup ? '/' : '/#/connections')
  return state
}

async function choose(page: Page, provider: 'Google' | 'Microsoft') {
  await page.getByRole('button', { name: new RegExp('^Sign in with ' + provider) }).click()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).locator('input[type=password]')).toHaveCount(0)
}

async function cache(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('headquarters.synced-items.v1')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    try {
      const stores = ['sources', 'items', 'bodies']
      const tx = database.transaction(stores)
      const rows = <T>(name: string) =>
        new Promise<T[]>((resolve, reject) => {
          const request = tx.objectStore(name).getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
      const [sources, items, bodies] = await Promise.all([
        rows<Connection>('sources'),
        rows<SyncedItem>('items'),
        rows<unknown>('bodies'),
      ])
      return {
        sources,
        items,
        bodies,
        step: JSON.parse(localStorage.getItem('headquarters.workspace.v1')!).setupStep,
        workspace: JSON.stringify([localStorage, sessionStorage]),
      }
    } finally {
      database.close()
    }
  })
}

test('A single Google login refreshes all three services and can pause, resume and remove them together', async ({
  page,
}) => {
  test.setTimeout(50000)
  const fixture = await mock(page, ['google'])
  await choose(page, 'Google')
  await expect(dialog(page).getByRole('checkbox', { checked: true })).toHaveCount(3)
  await button(page, 'Continue to Google').click()
  await expect(row(page)).toHaveCount(1)
  await expect.poll(async () => (await cache(page)).items.length, { timeout: 12000 }).toBe(4)
  expect(fixture.starts).toEqual([{ provider: 'google', services: ['mail', 'calendar', 'drive'] }])
  expect(fixture.reads).toHaveLength(4)
  expect(fixture.reads.filter((r) => r.kind === 'mail')).toEqual([
    { accountId, kind: 'mail', cursor: '' },
    { accountId, kind: 'mail', cursor: 'sealed-page' },
  ])
  expect(fixture.reads.every((r) => r.accountId === accountId)).toBe(true)
  const stored = await cache(page)
  expect(stored.sources).toHaveLength(3)
  expect(JSON.stringify(stored)).not.toContain(token)
  expect(stored.workspace).not.toContain(bodyText)
  expect(stored.workspace).not.toContain(label)
  expect(stored.bodies).toHaveLength(2)
  await row(page).click()
  await button(page, 'Pause').click()
  await expect.poll(async () => (await cache(page)).sources.map((s) => s.paused)).toEqual([true, true, true])
  await page.reload()
  await row(page).click()
  expect(fixture.reads).toHaveLength(4)
  await button(page, 'Resume').click()
  await expect.poll(() => fixture.reads.length, { timeout: 12000 }).toBe(8)
  await expect.poll(async () => (await cache(page)).sources.every((s) => !s.paused && !s.cursor)).toBe(true)
  await dialog(page)
    .getByRole('button', { name: /^Disconnect/ })
    .click()
  expect(fixture.removed).toHaveLength(0)
  await button(page, 'Disconnect and remove').click()
  await expect(row(page)).toHaveCount(0)
  expect(fixture.removed).toEqual([accountId])
  const removed = await cache(page)
  expect([removed.sources, removed.items, removed.bodies]).toEqual([[], [], []])
  expect(fixture.unexpected).toEqual([])
})

test('Microsoft setup requests only the chosen service and keeps synced data out of the workspace', async ({
  page,
}) => {
  const fixture = await mock(page, ['microsoft'], true)
  await choose(page, 'Microsoft')
  await dialog(page)
    .getByRole('checkbox', { name: /Outlook mail/i })
    .uncheck()
  await dialog(page)
    .getByRole('checkbox', { name: /Outlook calendar/i })
    .uncheck()
  await button(page, 'Continue to Microsoft').click()
  await expect(row(page)).toHaveCount(1)
  await expect.poll(async () => (await cache(page)).items.length).toBe(1)
  expect(fixture.starts).toEqual([{ provider: 'microsoft', services: ['drive'] }])
  expect(fixture.reads).toEqual([{ accountId, kind: 'drive', cursor: '' }])
  const stored = await cache(page)
  expect(stored.workspace).not.toContain('Venue notes.pdf')
  expect(stored.step).toBe('data')
  expect(stored.items[0]).toMatchObject({ kind: 'drive', title: 'Venue notes.pdf' })
  expect(fixture.unexpected).toEqual([])
})

test('Canceling a pending external login stops the attempt without connecting any source', async ({
  page,
}) => {
  const fixture = await mock(page)
  fixture.mode = 'pending'
  await choose(page, 'Microsoft')
  await button(page, 'Continue to Microsoft').click()
  await expect.poll(() => fixture.starts.length).toBe(1)
  await button(page, 'Cancel sign-in').click()
  await expect.poll(() => fixture.canceled).toEqual(['1'.repeat(43)])
  expect((await cache(page)).sources).toEqual([])
  expect(fixture.reads).toEqual([])
  expect(fixture.unexpected).toEqual([])
})

for (const mode of ['denied', 'narrow'] as const) {
  test('A ' + mode + ' provider grant leaves the workspace disconnected', async ({ page }) => {
    const fixture = await mock(page)
    fixture.mode = mode
    await choose(page, 'Google')
    await button(page, 'Continue to Google').click()
    await expect(dialog(page)).toContainText(
      mode === 'denied' ? 'Access was declined' : 'Choose the original account',
    )
    expect((await cache(page)).sources).toEqual([])
    expect(fixture.reads).toEqual([])
    expect(fixture.unexpected).toEqual([])
  })
}

test('Expired grants reconnect only to the original Microsoft account and exact selected service', async ({
  page,
}) => {
  const fixture = await mock(page)
  fixture.expire = true
  await choose(page, 'Microsoft')
  await dialog(page)
    .getByRole('checkbox', { name: /Outlook calendar/i })
    .uncheck()
  await dialog(page)
    .getByRole('checkbox', { name: /OneDrive/i })
    .uncheck()
  await button(page, 'Continue to Microsoft').click()
  await expect(row(page)).toContainText('Sign in again')
  await row(page).click()
  fixture.mode = 'wrong'
  await button(page, 'Sign in again').click()
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(1)
  await expect(dialog(page).getByRole('checkbox')).toBeDisabled()
  await button(page, 'Continue to Microsoft').click()
  await expect(dialog(page)).toContainText('Choose the original account')
  expect(fixture.starts[1]).toEqual({ provider: 'microsoft', services: ['mail'], accountId })
  expect(fixture.reads).toHaveLength(1)
  const old = await cache(page)
  expect(old.sources).toHaveLength(1)
  expect(old.sources[0]).toMatchObject({ accountId, error: 'expired' })
  expect(old.items).toHaveLength(0)
  fixture.mode = 'success'
  fixture.expire = false
  await button(page, 'Continue to Microsoft').click()
  await expect.poll(async () => (await cache(page)).items.length, { timeout: 10000 }).toBe(2)
  const fresh = await cache(page)
  expect(fresh.sources).toHaveLength(1)
  expect(fresh.sources[0]).toMatchObject({ accountId, kind: 'mail', error: '' })
  expect(fixture.reads.every((r) => r.accountId === accountId && r.kind === 'mail')).toBe(true)
  expect(fixture.unexpected).toEqual([])
})
