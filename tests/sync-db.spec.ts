import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

declare global {
  interface Window {
    hqTestDb: typeof import('../src/sync/db')
  }
}

// Exercise the real IndexedDB engine on an isolated origin. These modules
// are served by Playwright only, not exposed by the packaged companion.
const origin = 'https://sync-storage.invalid'
const script = (file: string) =>
  ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
const db = script('src/sync/db.ts')
const keys = script('src/searchKey.ts')

async function open(page: Page) {
  await page.route(origin + '/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<script type="module">import * as db from "/sync/db";window.hqTestDb = db</script>',
      })
    }
    if (!['/sync/db', '/searchKey'].includes(path)) return route.abort()
    return route.fulfill({ contentType: 'text/javascript', body: path === '/sync/db' ? db : keys })
  })
  await page.goto(origin)
  await page.waitForFunction(() => !!window.hqTestDb)
}

const mail = { provider: 'mac', kind: 'mail', id: 'first', accountId: 'one', label: 'Synthetic one' } as const
const other = { ...mail, id: 'second', accountId: 'two', label: 'Synthetic two' }

test('A mailbox larger than a workspace can resume, page, search and open a single body', async ({
  page,
}) => {
  await open(page)
  const count = 2048
  await page.evaluate(
    async ({ mail, count }) => {
      const api = window.hqTestDb
      localStorage.setItem('headquarters.workspace.v1', 'unchanged')
      await api.addSources([mail])
      let [source] = await api.listSources()
      for (let offset = 0; offset < count; offset += 64) {
        const page = Array.from({ length: 64 }, (_, n) => {
          const index = offset + n
          return {
            id: String(index),
            title: 'Subject ' + index,
            from: 'Contact ' + index,
            at: 1000000 + index,
            text: 'X'.repeat(2400) + (index === count - 1 ? ' Café ΔΙΟΣ' : ''),
            unread: index % 3 === 0,
          }
        })
        source = (await api.savePage(source, page, 'c'.repeat(192 * 1024)))!
      }
    },
    { mail, count },
  )
  await page.reload()
  const result = await page.evaluate(async () => {
    const api = window.hqTestDb
    const [source] = await api.listSources()
    const latest = await api.queryItems({ kind: 'mail' })
    const following = await api.queryItems({ sourceId: source.id, offset: 40, limit: 2 })
    const match = await api.queryItems({ search: 'CAFE\u0301 διοσ', kind: 'mail' })
    const first = await api.getItem(source.id, match.items[0].id)
    const unread = await api.queryItems({ kind: 'mail', unread: true, limit: 1 })
    const oldest = await api.queryItems({ ascending: true, limit: 1 })
    const fresh = (await api.markError(source, 'staleCursor', true))!
    const removed = await api.savePage(fresh, [], '')
    const canceled = new AbortController()
    const request = api.queryItems({ search: 'query', signal: canceled.signal })
    canceled.abort()
    return {
      latest: [latest.total, latest.items.length, latest.items[0].id],
      following: following.items.map((x) => x.id),
      oldest: oldest.items[0].id,
      unread: [unread.total, unread.items[0].id],
      match: [match.total, match.items[0].id, 'text' in match.items[0]],
      detail: [first?.text?.slice(-9), first?.sourceId],
      state: [source.count, source.cursor.length, source.updated, removed?.count],
      workspace: localStorage.getItem('headquarters.workspace.v1'),
      canceled: await request.catch((err) => err.name),
    }
  })
  expect(result).toEqual({
    latest: [count, 40, '2047'],
    following: ['2007', '2006'],
    oldest: '0',
    unread: [683, '2046'],
    match: [1, '2047', false],
    detail: ['Café ΔΙΟΣ', 'first'],
    state: [count, 192 * 1024, 0, 0],
    workspace: 'unchanged',
    canceled: 'AbortError',
  })
})

test('A failed traversal keeps old rows until a fresh last page and never deletes another source', async ({
  page,
}) => {
  await open(page)
  const result = await page.evaluate(
    async ({ mail, other }) => {
      const api = window.hqTestDb
      await api.addSources([mail, other])
      const [first, second] = await api.listSources()
      const base = { id: 'shared', title: 'Subject one', at: 10, text: 'Body one' }
      await api.savePage(second, [{ ...base, text: 'Body two' }], '')
      const complete = (await api.savePage(first, [base, { ...base, id: '\uffff0' }], ''))!
      const partial = (await api.savePage(
        complete,
        [
          { ...base, title: 'Edited', text: '' },
          { ...base, id: 'new' },
        ],
        'p2',
      ))!
      const failed = (await api.markError(partial, 'offline'))!
      const restarting = (await api.markError(failed, 'expired', true))!
      const visible = await api.queryItems({ sourceId: mail.id, search: 'Body one' })
      const cleared = await api.getItem(mail.id, 'shared')
      const retry = (await api.savePage(restarting, [base, base], 'p2'))!
      const finished = (await api.savePage(retry, [base], ''))!
      const after = await api.queryItems()
      const otherBody = await api.getItem(other.id, 'shared')
      await api.removeSource(mail.id)
      return {
        during: [failed.error, failed.count, failed.cursor, failed.updated === complete.updated],
        invalid: [restarting.cursor, restarting.generation !== failed.generation],
        survived: [visible.total, cleared?.text],
        end: [finished.count, finished.error, finished.cursor, after.total, otherBody?.text],
        afterRemove: [
          (await api.queryItems({ search: 'body one' })).total,
          (await api.queryItems({ search: 'body two' })).total,
        ],
      }
    },
    { mail, other },
  )
  expect(result).toEqual({
    during: ['offline', 3, 'p2', true],
    invalid: ['', true],
    survived: [2, ''],
    end: [1, '', '', 2, 'Body two'],
    afterRemove: [0, 1],
  })
})

test('Two tabs cannot commit the same page twice or revive a paused, removed or reset account', async ({
  page,
  context,
}) => {
  const tab = await context.newPage()
  await Promise.all([open(page), open(tab)])
  const first = await page.evaluate(
    async ({ mail, other }) => {
      const api = window.hqTestDb
      await api.addSources([mail, other], await api.currentEpoch())
      return (await api.listSources())[0]
    },
    { mail, other },
  )
  const pages = await Promise.all(
    [page, tab].map((tab, index) =>
      tab.evaluate(
        async ({ first, index }) => {
          return window.hqTestDb.savePage(first, [{ id: 'entry' + index, title: 'Subject', at: 1 }], 'p2')
        },
        { first, index },
      ),
    ),
  )
  const accepted = pages.filter((p) => !!p)
  expect(accepted).toHaveLength(1)
  const ids = [mail.id, other.id]
  await tab.evaluate(async (ids) => window.hqTestDb.setPaused(ids, true), ids)
  const paused = await page.evaluate(async (stale) => {
    const api = window.hqTestDb
    return [
      (await api.listSources()).every((source) => source.paused),
      await api.savePage(stale, [], ''),
      await api.markError(stale, 'disconnected'),
    ]
  }, accepted[0]!)
  expect(paused).toEqual([true, null, null])
  const reconnected = await tab.evaluate(
    async ({ mail, other, ids }) => {
      const api = window.hqTestDb
      await api.setPaused(ids, false)
      const [stale] = await api.listSources()
      await api.removeSource(ids)
      await api.addSources([mail, other])
      return { stale, epoch: await api.currentEpoch() }
    },
    { mail, other, ids },
  )
  expect(
    await page.evaluate(
      async (stale) => window.hqTestDb.savePage(stale, [{ id: 'late', title: 'Late', at: 0 }], 'p2'),
      reconnected.stale,
    ),
  ).toBeNull()
  expect(await tab.evaluate(async () => (await window.hqTestDb.clearSources()).map((x) => x.id))).toEqual(ids)
  const final = await page.evaluate(
    async ({ mail, epoch }) => {
      const api = window.hqTestDb
      const refused = await api.addSources([mail], epoch).then(
        () => false,
        () => true,
      )
      return [refused, (await api.listSources()).length, (await api.queryItems()).total]
    },
    { mail, epoch: reconnected.epoch },
  )
  expect(final).toEqual([true, 0, 0])
})

test('Overnight calendar overlaps, tied timestamps and file metadata honor scoped queries', async ({
  page,
}) => {
  await open(page)
  const result = await page.evaluate(async (mail) => {
    const api = window.hqTestDb
    await api.addSources([
      { ...mail, id: 'calendar', kind: 'calendar' },
      { ...mail, id: 'drive', kind: 'drive' },
    ])
    const [calendar, drive] = await api.listSources()
    const events = [
      { id: 'a', title: 'Already ended', at: 2, end: 10 },
      { id: 'b', title: 'Overnight', at: 4, end: 11 },
      { id: 'c', title: 'Today', at: 10, end: 12 },
      { id: 'd', title: 'Later', at: 20, end: 21 },
    ]
    await api.savePage(calendar, events, '')
    await api.savePage(drive, [{ id: 'c', title: 'Book', at: 10, folder: '図書館' }], '')
    const date = await api.queryItems({ from: 10, until: 20, kind: 'calendar', ascending: true })
    const all = await api.queryItems({ kind: 'calendar', ascending: true, limit: Infinity })
    const files = await api.queryItems({ kind: 'drive', search: '図書' })
    const tied = await api.queryItems({ from: 10, until: 11, offset: 1, limit: 1 })
    const wrong = await api.queryItems({ sourceId: 'drive', kind: 'calendar' })
    return [
      date.items.map((x) => x.id),
      files.total,
      tied.total,
      tied.items[0].sourceId,
      wrong.total,
      all.total,
    ]
  }, mail)
  expect(result).toEqual([['b', 'c'], 1, 2, 'calendar', 0, 4])
})

test('Aborting the final write rolls back the page, stale row sweep and cursor together', async ({
  page,
}) => {
  await open(page)
  const result = await page.evaluate(async (mail) => {
    const api = window.hqTestDb
    await api.addSources([mail])
    const [source] = await api.listSources()
    const saved = (await api.savePage(
      source,
      [{ id: 'old', at: 10, title: 'Before', text: 'Still available' }],
      '',
    ))!
    const partial = (await api.savePage(saved, [], 'restore-me'))!
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const write = put.apply(this, args)
      if (this.name === 'sources') this.transaction.abort()
      return write
    }
    const rejected = await api
      .savePage(partial, [{ id: 'new', at: 20, title: 'After', text: 'Not saved' }], '')
      .then(
        () => false,
        () => true,
      )
    IDBObjectStore.prototype.put = put
    const [after] = await api.listSources()
    return [
      rejected,
      after.cursor,
      after.revision === partial.revision,
      (await api.getItem(mail.id, 'old'))?.text,
      !!(await api.getItem(mail.id, 'new')),
    ]
  }, mail)
  expect(result).toEqual([true, 'restore-me', true, 'Still available', false])
})

test('Canceling a search with a queued result never reads the aborted transaction', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await open(page)
  const results = await page.evaluate(async (mail) => {
    const api = window.hqTestDb
    await api.addSources([mail])
    const [source] = await api.listSources()
    await api.savePage(source, [{ id: 'first', title: 'A', text: 'body', at: 1 }], '')
    // Cancel immediately before the success listener runs, as can happen when
    // a result is already queued and the user changes the query or navigates.
    const cursor = new AbortController()
    const original = IDBIndex.prototype.openCursor
    IDBIndex.prototype.openCursor = function (...args) {
      const request = original.apply(this, args)
      request.addEventListener('success', () => cursor.abort(), { once: true })
      return request
    }
    const first = await api.queryItems({ signal: cursor.signal }).catch((e) => e.name)
    IDBIndex.prototype.openCursor = original
    const bodies = new AbortController()
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = getAll.apply(this, args)
      if (this.name === 'bodies') request.addEventListener('success', () => bodies.abort(), { once: true })
      return request
    }
    const second = await api.queryItems({ search: 'body', signal: bodies.signal }).catch((e) => e.name)
    IDBObjectStore.prototype.getAll = getAll
    return [first, second, (await api.queryItems({ search: 'body' })).total]
  }, mail)
  expect(results).toEqual(['AbortError', 'AbortError', 1])
  expect(errors).toEqual([])
})
