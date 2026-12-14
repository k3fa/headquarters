import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from '@playwright/test'
import { empty } from '../src/sample'
import type { Data } from '../src/types'

const key = 'headquarters.workspace.v1'
const workspace = (page: Page): Promise<Data> =>
  page.evaluate((id) => JSON.parse(localStorage.getItem(id)!), key)
const dialog = (page: Page) => page.getByRole('dialog')
const files = (page: Page) => page.getByRole('region', { name: 'Linked files' })

// Only the picker is replaced. The isolated test origin provides actual
// FileSystemFileHandles and Chromium's own IndexedDB structured cloning.
async function open(page: Page, options: { data?: Data; unsupported?: boolean } = {}) {
  await page.addInitScript(
    ({ key, data, unsupported }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
      Object.defineProperty(window, 'showOpenFilePicker', {
        configurable: true,
        value: unsupported
          ? undefined
          : async () => {
              const directory = await navigator.storage.getDirectory()
              return [await directory.getFileHandle(sessionStorage.getItem('chosen')!)]
            },
      })
      const getFile = FileSystemFileHandle.prototype.getFile
      FileSystemFileHandle.prototype.getFile = function () {
        sessionStorage.setItem('reads', String(Number(sessionStorage.getItem('reads')) + 1))
        return getFile.call(this)
      }
    },
    { key, data: options.data ?? empty(), unsupported: !!options.unsupported },
  )
  await page.goto('/#/connections')
  await expect(page.getByRole('heading', { name: 'Your data' })).toBeVisible()
}

async function write(page: Page, text: string, name = 'Local notes.md') {
  await page.evaluate(
    async ({ text, name }) => {
      const directory = await navigator.storage.getDirectory()
      const file = await directory.getFileHandle(name, { create: true })
      const writer = await file.createWritable()
      await writer.write(text)
      await writer.close()
      sessionStorage.setItem('chosen', name)
    },
    { text, name },
  )
}

async function choose(page: Page) {
  await page.getByRole('button', { name: /^Link a file/ }).click()
  await dialog(page)
    .getByRole('button', { name: /Choose file/ })
    .click()
}

async function connect(page: Page, text = 'Before editing') {
  await write(page, text)
  await choose(page)
  await expect(dialog(page)).toContainText('1 new · 0 changed')
  await dialog(page).getByRole('button', { name: 'Link file' }).click()
  await expect(files(page)).toContainText('Local notes.md')
}

async function unlink(page: Page) {
  await files(page)
    .getByRole('button', { name: /More actions/ })
    .click()
  await files(page).getByRole('button', { name: 'Unlink' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Unlink file?' })).toBeVisible()
}

async function rejectWorkspaceWrites(page: Page) {
  await page.evaluate((workspaceKey) => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === workspaceKey)
        throw new DOMException('Test quota reached', 'QuotaExceededError')
      save.call(this, name, value)
    }
  }, key)
}

async function previewRestore(page: Page, data: Data) {
  await page.getByRole('button', { name: /Restore backup/ }).click()
  await dialog(page)
    .locator('input[type=file]')
    .setInputFiles({
      name: 'workspace.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(data)),
    })
  await dialog(page).getByRole('checkbox').check()
}

test('A linked note refreshes only on request, previews changes and keeps copies by default', async ({
  page,
}) => {
  await open(page)
  await connect(page)
  const reads = () => page.evaluate(() => Number(sessionStorage.getItem('reads')))
  const original = (await workspace(page)).notes[0]
  expect(original.text).toBe('Before editing')
  expect(await reads()).toBe(1)
  await page.reload()
  await expect(files(page)).toContainText('Local notes.md')
  expect(await reads()).toBe(1)
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(files(page)).toContainText('Already up to date')
  await write(page, 'After editing')
  expect(await reads()).toBe(2)
  for (const action of ['Cancel', 'Apply']) {
    await files(page).getByRole('button', { name: 'Refresh' }).click()
    await expect(dialog(page)).toContainText('0 new · 1 changed')
    await expect(dialog(page)).toContainText('After editing')
    expect((await workspace(page)).notes).toEqual([original])
    await dialog(page).getByRole('button', { name: action, exact: true }).click()
    await expect(dialog(page)).toHaveCount(0)
  }
  const data = await workspace(page)
  expect(data.notes).toEqual([expect.objectContaining({ id: original.id, text: 'After editing' })])
  expect(JSON.stringify(data)).not.toMatch(/"handle"|"digest"|"permission"/)
  await choose(page)
  await expect(dialog(page).getByRole('alert')).toContainText('already linked')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await unlink(page)
  await expect(dialog(page).getByLabel('Also remove 1 imported record')).not.toBeChecked()
  await dialog(page).getByRole('button', { name: 'Keep copies and unlink' }).click()
  await expect(files(page)).toHaveCount(0)
  expect((await workspace(page)).notes).toEqual(data.notes)
})

test('Editing a linked note protects it on both refresh and unlink', async ({ page }) => {
  await open(page)
  await connect(page)
  await page.goto('/#/notes')
  await page.getByRole('button', { name: /Local notes.*Before editing/ }).click()
  await dialog(page).getByRole('textbox', { name: 'Note', exact: true }).fill('Local changes')
  await dialog(page).getByRole('button', { name: 'Save' }).click()
  await page.goto('/#/connections')
  await write(page, 'Source changes')
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('1 edited record kept')
  await expect(dialog(page)).toContainText('No changes to apply')
  await page.keyboard.press('Escape')
  await unlink(page)
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'Keep copies and unlink' }).click()
  await expect(files(page)).toHaveCount(0)
  expect((await workspace(page)).notes[0].text).toBe('Local changes')
  const actual = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    return (await (await root.getFileHandle('Local notes.md')).getFile()).text()
  })
  expect(actual).toBe('Source changes')
})

test('Deleting a note in the workspace keeps it deleted after a file refresh', async ({ page }) => {
  await open(page)
  await connect(page)
  await page.goto('/#/notes')
  await page.getByRole('button', { name: /Local notes.*Before editing/ }).click()
  await dialog(page).getByRole('button', { name: 'Delete note' }).click()
  await dialog(page).getByRole('button', { name: 'Delete note' }).click()
  await page.goto('/#/connections')
  await write(page, 'Source changes')
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('1 deleted record left out')
  await expect(dialog(page).getByRole('button', { name: 'Apply' })).toHaveCount(0)
  expect((await workspace(page)).notes).toEqual([])
})

function calendar(change = false) {
  function event(id: string, title: string, hour: string) {
    return [
      'BEGIN:VEVENT',
      'UID:' + id,
      'SUMMARY:' + title,
      'DTSTART:20260309T' + hour + '0000',
      'DTEND:20260309T' + hour + '3000',
      'END:VEVENT',
    ]
  }
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...event('prior', 'Prior', '08'),
    ...event('planning', change ? 'Updated' : 'Planning', '09'),
    ...(change ? event('review', 'Review', '10') : []),
    'END:VCALENDAR',
  ].join('\r\n')
}

test('Calendar refresh detects changes and unlink removes only records this link created', async ({
  page,
}) => {
  const data = empty()
  data.events.push({
    id: 'unrelated',
    title: 'Prior',
    date: '2026-03-09',
    time: '08:00',
    duration: 30,
    location: '',
    notes: '',
    color: 'green',
  })
  await open(page, { data })
  await write(page, calendar(), 'day.ics')
  await choose(page)
  await expect(dialog(page)).toContainText('1 new · 0 changed')
  await expect(dialog(page)).toContainText('1 duplicate')
  await dialog(page).getByRole('button', { name: 'Link file' }).click()
  await expect(files(page)).toContainText('Calendar')
  const first = (await workspace(page)).events[1]
  await write(page, calendar(true), 'day.ics')
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('1 new · 1 changed')
  await dialog(page).getByRole('button', { name: 'Apply' }).click()
  await expect(dialog(page)).toHaveCount(0)
  const saved = (await workspace(page)).events
  expect(saved.map((event) => event.title)).toEqual(['Prior', 'Updated', 'Review'])
  expect(saved[1].id).toBe(first.id)
  await unlink(page)
  await dialog(page).getByLabel('Also remove 2 imported records').check()
  await dialog(page).getByRole('button', { name: 'Remove and unlink' }).click()
  await expect(files(page)).toHaveCount(0)
  expect((await workspace(page)).events).toEqual(data.events)
})

test('Renewing read access, denial, missing file and retry are explicit steps', async ({ page }) => {
  await open(page)
  await connect(page)
  await page.evaluate(() => {
    const prototype = FileSystemFileHandle.prototype
    Object.defineProperty(prototype, 'queryPermission', {
      configurable: true,
      value: async () => sessionStorage.getItem('permission') ?? 'prompt',
    })
    Object.defineProperty(prototype, 'requestPermission', {
      configurable: true,
      value: async (options: { mode: string }) => {
        sessionStorage.setItem('requested', options.mode)
        return sessionStorage.getItem('accept') ? 'granted' : 'denied'
      },
    })
    const getFile = prototype.getFile
    prototype.getFile = function () {
      if (sessionStorage.getItem('missing')) throw new DOMException('Missing', 'NotFoundError')
      return getFile.call(this)
    }
  })
  const row = files(page)
  await row.getByRole('button', { name: 'Refresh' }).click()
  await row.getByRole('button', { name: 'Allow access' }).click()
  await expect(row.getByRole('alert')).toContainText('Access denied')
  expect(await page.evaluate(() => sessionStorage.getItem('requested'))).toBe('read')
  expect(await page.evaluate(() => sessionStorage.getItem('reads'))).toBe('1')
  await page.evaluate(() => {
    sessionStorage.setItem('accept', 'yes')
    sessionStorage.setItem('missing', 'yes')
  })
  await row.getByRole('button', { name: 'Retry' }).click()
  await row.getByRole('button', { name: 'Allow access' }).click()
  await expect(row.getByRole('alert')).toContainText('File not found')
  await page.evaluate(() => {
    sessionStorage.setItem('permission', 'granted')
    sessionStorage.removeItem('missing')
  })
  await row.getByRole('button', { name: 'Retry' }).click()
  await expect(row).toContainText('Already up to date')
})

test('Browsers without a file picker offer a one-time import', async ({ page }) => {
  await open(page, { unsupported: true })
  await page.getByRole('button', { name: /Import a copy/ }).click()
  await expect(dialog(page).getByRole('heading')).toHaveText('Import file')
})

test('Resetting the workspace forgets file handles and local copies', async ({ page }) => {
  await open(page)
  await connect(page)
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'Clear workspace' }).click()
  await dialog(page).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(page.locator('.view-brief')).toBeVisible()
  await page.goto('/#/connections')
  await choose(page)
  await expect(dialog(page)).toContainText('1 new · 0 changed')
  expect((await workspace(page)).notes).toEqual([])
  await page.keyboard.press('Escape')
  await expect(files(page)).toHaveCount(0)
})

test('File dialogs and rows fit narrow screens and have no serious accessibility violations', async ({
  page,
}) => {
  test.setTimeout(60000)
  await page.setViewportSize({ width: 320, height: 780 })
  await open(page)
  const check = async (selector: string) => {
    const { violations } = await new AxeBuilder({ page }).include(selector).analyze()
    const serious = violations.filter((issue) => issue.impact === 'serious' || issue.impact === 'critical')
    expect(serious.map((issue) => [issue.id, issue.nodes.map((node) => node.target)])).toEqual([])
    const overflow = await page.locator(selector).evaluate((node) => node.scrollWidth - node.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(
      1,
    )
  }
  await write(page, 'Text to preview', 'Long'.repeat(35) + '.txt')
  await choose(page)
  await expect(dialog(page)).toContainText('1 new · 0 changed')
  await check('dialog[open]')
  await dialog(page).getByRole('button', { name: 'Link file' }).click()
  await expect(files(page)).toBeVisible()
  await check('.linked-files')
  await unlink(page)
  await check('dialog[open]')
})

test('A workspace edit in another tab invalidates a pending refresh without changing the tracked copy', async ({
  page,
}) => {
  await open(page)
  await connect(page)
  await write(page, 'New source content')
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('0 new · 1 changed')
  const other = await page.context().newPage()
  await other.goto('/#/notes')
  await other.getByRole('button', { name: /Local notes.*Before editing/ }).click()
  await dialog(other).getByRole('textbox', { name: 'Note', exact: true }).fill('New local content')
  await dialog(other).getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByText('Workspace updated in another tab')).toBeAttached()
  await dialog(page).getByRole('button', { name: 'Apply' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('workspace changed')
  await page.keyboard.press('Escape')
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('1 edited record kept')
  expect((await workspace(page)).notes[0].text).toBe('New local content')
  await other.close()
})

test('Restoring a backup keeps copies but forgets links', async ({ page }) => {
  await open(page)
  await connect(page)
  const backup = await workspace(page)
  await previewRestore(page, backup)
  await dialog(page).getByRole('button', { name: 'Restore backup' }).click()
  await expect(page.locator('.view-brief')).toBeVisible()
  await page.goto('/#/connections')
  await choose(page)
  await expect(dialog(page)).toContainText('1 duplicate')
  expect((await workspace(page)).notes).toEqual(backup.notes)
  await page.keyboard.press('Escape')
  await expect(files(page)).toHaveCount(0)
})

test('A refused workspace write cannot leave a new link without a copy', async ({ page }) => {
  await open(page)
  await write(page, 'Only in the file')
  await choose(page)
  await expect(dialog(page)).toContainText('1 new · 0 changed')
  await rejectWorkspaceWrites(page)
  await dialog(page).getByRole('button', { name: 'Link file' }).click()
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  expect((await workspace(page)).notes).toEqual([])
  await page.reload()
  await choose(page)
  await expect(dialog(page)).toContainText('1 new · 0 changed')
  await expect(files(page)).toHaveCount(0)
})

test('A refused workspace write keeps the previous file revision available to refresh', async ({ page }) => {
  await open(page)
  await connect(page)
  const original = await workspace(page)
  await write(page, 'Changed on disk')
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('0 new · 1 changed')
  await rejectWorkspaceWrites(page)
  await dialog(page).getByRole('button', { name: 'Apply' }).click()
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  expect(await workspace(page)).toEqual(original)
  await page.reload()
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog(page)).toContainText('0 new · 1 changed')
  await dialog(page).getByRole('button', { name: 'Apply' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await workspace(page)).notes).toEqual([
    expect.objectContaining({ id: original.notes[0].id, text: 'Changed on disk' }),
  ])
})

for (const action of ['Clear workspace', 'Restore backup']) {
  test(`A failed ${action} write preserves the linked file and workspace`, async ({ page }) => {
    await open(page)
    await connect(page)
    const original = await workspace(page)
    if (action === 'Clear workspace') {
      await page.goto('/#/settings')
      await page.getByRole('button', { name: action }).click()
    } else await previewRestore(page, empty())
    await rejectWorkspaceWrites(page)
    await dialog(page).getByRole('button', { name: action }).click()
    await expect(dialog(page).getByRole('alert')).toContainText('Could not save the replacement')
    expect(await workspace(page)).toEqual(original)
    await page.reload()
    await page.goto('/#/connections')
    await expect(files(page)).toContainText('Local notes.md')
    await files(page).getByRole('button', { name: 'Refresh' }).click()
    await expect(files(page)).toContainText('Already up to date')
  })
}

test('A stale reset confirmation cannot clear links after another tab saves', async ({ page }) => {
  await open(page)
  await connect(page)
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'Clear workspace' }).click()
  const other = await page.context().newPage()
  await other.goto('/#/settings')
  await other.getByLabel('Display name').fill('Updated elsewhere')
  await other.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(page).getByRole('button', { name: 'Clear workspace' })).toBeDisabled()
  await other.close()
  await page.reload()
  await page.goto('/#/connections')
  const saved = await workspace(page)
  expect(saved.profile.name).toBe('Updated elsewhere')
  expect(saved.notes[0].text).toBe('Before editing')
  await expect(files(page)).toContainText('Local notes.md')
})

test('A workspace change during the file clear rolls back the pending reset', async ({ page }) => {
  await open(page)
  await connect(page)
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'Clear workspace' }).click()
  // Simulate another tab's write reaching storage after confirmation but
  // before the app's clear-success callback. No storage event has run yet.
  await page.evaluate((workspaceKey) => {
    const clear = IDBObjectStore.prototype.clear
    IDBObjectStore.prototype.clear = function () {
      const request = clear.call(this)
      if (this.name === 'files')
        request.addEventListener('success', () => {
          const latest = JSON.parse(localStorage.getItem(workspaceKey)!)
          latest.profile.name = 'Saved while clearing'
          localStorage.setItem(workspaceKey, JSON.stringify(latest))
        })
      return request
    }
  }, key)
  await dialog(page).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('workspace changed')
  expect((await workspace(page)).profile.name).toBe('Saved while clearing')
  await page.reload()
  await page.goto('/#/connections')
  await expect(files(page)).toContainText('Local notes.md')
  expect((await workspace(page)).notes[0].text).toBe('Before editing')
})

test('An external reset retires the mounted linked file list without reading a file', async ({ page }) => {
  await open(page)
  await connect(page)
  const other = await page.context().newPage()
  await other.goto('/#/settings')
  await other.getByRole('button', { name: 'Clear workspace' }).click()
  await dialog(other).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(other.locator('.view-brief')).toBeVisible()
  await expect(files(page)).toHaveCount(0)
  expect((await workspace(page)).notes).toEqual([])
  expect(await page.evaluate(() => sessionStorage.getItem('reads'))).toBe('1')
  await other.close()
})

test('A mounted row cannot read a handle unlinked in another tab', async ({ page }) => {
  await open(page)
  await connect(page)
  const other = await page.context().newPage()
  await open(other)
  await unlink(other)
  await dialog(other).getByRole('button', { name: 'Keep copies and unlink' }).click()
  await expect(files(other)).toHaveCount(0)
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await expect(files(page).getByRole('alert')).toContainText('file link changed')
  expect(await page.evaluate(() => sessionStorage.getItem('reads'))).toBe('1')
  await other.close()
})

test('A permission check cannot read a revoked handle when another tab unlinks during the prompt', async ({
  page,
}) => {
  await open(page)
  await connect(page)
  const other = await page.context().newPage()
  await open(other)
  await unlink(other)
  await page.evaluate(() => {
    Object.defineProperty(FileSystemFileHandle.prototype, 'queryPermission', {
      value: () =>
        new Promise((resolve) => {
          sessionStorage.setItem('checking', 'yes')
          window.addEventListener('releasePermission', () => resolve('granted'), { once: true })
        }),
    })
  })
  await files(page).getByRole('button', { name: 'Refresh' }).click()
  await page.waitForFunction(() => sessionStorage.getItem('checking'))
  await dialog(other).getByRole('button', { name: 'Keep copies and unlink' }).click()
  await expect(files(other)).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('releasePermission')))
  await expect(files(page).getByRole('alert')).toContainText('file link changed')
  expect(await page.evaluate(() => sessionStorage.getItem('reads'))).toBe('1')
  await other.close()
})
