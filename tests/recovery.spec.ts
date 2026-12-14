import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readBackup } from '../src/validation'
import { empty } from '../src/sample'
import type { Data } from '../src/types'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const key = 'headquarters.workspace.v1'
const raw = (page: Page) => page.evaluate((k) => localStorage.getItem(k), key)
const read = async (page: Page) => readBackup((await raw(page))!)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const modal = (page: Page) => page.getByRole('dialog')
async function open(page: Page, path = 'settings') {
  await page.goto('/#/' + path)
  await expect(page.locator('main')).toBeVisible()
}
async function name(page: Page, text: string) {
  await page.getByLabel('Display name').fill(text)
  await button(page, 'Save').click()
}
async function quota(page: Page) {
  await page.evaluate((k) => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (id, value) {
      if (id === k && sessionStorage.getItem('noSpace')) throw new DOMException('Quota', 'QuotaExceededError')
      set.call(this, id, value)
    }
    sessionStorage.setItem('noSpace', '1')
  }, key)
}

test('a late storage notification cannot resurrect an older workspace or block the next save', async ({
  page,
}) => {
  await open(page)
  const old = await raw(page)
  await name(page, 'New local name')
  await page.evaluate(
    ({ key, old }) =>
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: old, storageArea: localStorage })),
    { key, old },
  )
  await button(page, 'Dark').click()
  expect((await read(page)).theme).toBe('dark')
  await expect(page.getByLabel('Display name')).toHaveValue('New local name')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('pageshow reconciles missed saves and still allows writing in the resumed tab', async ({ page }) => {
  await open(page)
  await page.evaluate((k) => {
    const data = JSON.parse(localStorage.getItem(k)!)
    data.profile.name = 'While suspended'
    localStorage.setItem(k, JSON.stringify(data))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  }, key)
  await expect(page.getByLabel('Display name')).toHaveValue('While suspended')
  await button(page, 'Dark').click()
  expect((await read(page)).theme).toBe('dark')
})

test('a quota failure can be retried after navigating without duplicating history', async ({ page }) => {
  await open(page)
  await quota(page)
  await name(page, 'Temporarily unsaved')
  expect((await read(page)).profile.name).not.toBe('Temporarily unsaved')
  await button(page, 'Daily brief').click()
  await page.evaluate(() => sessionStorage.removeItem('noSpace'))
  await button(page, 'Try saving again').click({ timeout: 2500 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('All changes saved on this device.')
  await page.reload()
  await expect(page.locator('h1')).toContainText('Temporarily')
  expect((await read(page)).history.filter((h) => h.title === 'Updated display name')).toHaveLength(1)
})

test('conflicting temporary edits remain exportable until an explicit reload', async ({ page, context }) => {
  await open(page)
  const other = await context.newPage()
  await open(other)
  await quota(page)
  await name(page, 'Local draft')
  await name(other, 'Saved elsewhere')
  await expect(page.getByRole('alert')).toContainText('Another tab saved changes')
  await expect(button(page, 'Try saving again')).toHaveCount(0)
  const copy = page.waitForEvent('download')
  await button(page, 'Export a copy').click()
  expect(readBackup(await readFile(await (await copy).path(), 'utf8')).profile.name).toBe('Local draft')
  page.once('dialog', (d) => d.dismiss())
  await button(page, 'Load latest').click()
  await expect(page.getByLabel('Display name')).toHaveValue('Local draft')
  page.once('dialog', (d) => d.accept())
  await button(page, 'Load latest').click()
  await expect(page.getByLabel('Display name')).toHaveValue('Saved elsewhere')
  expect((await read(other)).profile.name).toBe('Saved elsewhere')
})

test('clearing browser storage pauses saves until explicitly recovered', async ({ page, context }) => {
  await open(page)
  await name(page, 'Surviving copy')
  const other = await context.newPage()
  await open(other)
  await other.evaluate(() => localStorage.clear())
  await expect(page.getByRole('alert')).toContainText('Browser storage was cleared')
  await button(page, 'Dark').click()
  expect(await raw(other)).toBeNull()
  await button(page, 'Save on this device').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  const data = await read(page)
  expect(data.profile.name).toBe('Surviving copy')
  expect(data.theme).toBe('dark')
})

test('a tab cannot use the recovery button to overwrite a newly created workspace', async ({ page }) => {
  await open(page)
  const newer = empty()
  newer.profile.name = 'Newer workspace'
  await page.evaluate((k) => {
    localStorage.removeItem(k)
    window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: null, storageArea: localStorage }))
  }, key)
  await expect(button(page, 'Save on this device')).toBeVisible()
  await page.evaluate(({ key, newer }) => localStorage.setItem(key, JSON.stringify(newer)), { key, newer })
  await button(page, 'Save on this device').click()
  expect((await read(page)).profile.name).toBe('Newer workspace')
  await expect(button(page, 'Load latest')).toBeVisible()
})

async function editNote(page: Page) {
  await open(page, 'notes')
  await page.locator('.hq-note button').first().click()
  await expect(modal(page).getByLabel('Title')).toBeVisible()
}
async function changeFirstNote(page: Page, remove = false) {
  await page.evaluate(
    ({ key, remove }) => {
      const data = JSON.parse(localStorage.getItem(key)!) as Data
      if (remove) data.notes.shift()
      else data.notes[0].text = 'New text from another tab'
      localStorage.setItem(key, JSON.stringify(data))
    },
    { key, remove },
  )
}
test('a stale editor keeps the unsaved draft and can load the latest note after confirmation', async ({
  page,
  context,
}) => {
  await editNote(page)
  const other = await context.newPage()
  await open(other)
  await modal(page).getByLabel('Title').fill('Draft title')
  await changeFirstNote(other)
  await expect(modal(page).getByRole('alert')).toContainText('This item changed')
  await expect(modal(page).getByLabel('Title')).toHaveValue('Draft title')
  await expect(button(page, 'Save note')).toHaveCount(0)
  page.once('dialog', (d) => d.accept())
  await button(page, 'Load latest').click()
  await expect(modal(page).locator('textarea')).toHaveValue('New text from another tab')
  await expect(modal(page).getByLabel('Title')).not.toHaveValue('Draft title')
})
test('a deleted note cannot be silently re-created, but its draft can be saved under a new ID', async ({
  page,
  context,
}) => {
  await editNote(page)
  const other = await context.newPage()
  await open(other)
  const original = (await read(other)).notes[0]
  await modal(page).locator('textarea').fill('Unsubmitted draft')
  await changeFirstNote(other, true)
  await expect(modal(page).getByRole('alert')).toContainText('This item was deleted')
  expect((await read(page)).notes).toHaveLength(0)
  await button(page, 'Save as new').click()
  const copy = (await read(page)).notes[0]
  expect(copy.text).toBe('Unsubmitted draft')
  expect(copy.id).not.toBe(original.id)
})
test('unrelated changes do not invalidate a note, and a missed conflicting save is caught at submit', async ({
  page,
  context,
}) => {
  await editNote(page)
  const other = await context.newPage()
  await open(other)
  await name(other, 'Other name')
  await expect(page.getByText('Workspace updated in another tab')).toBeAttached()
  await modal(page).getByLabel('Title').fill('Local title')
  await expect(button(page, 'Save note')).toBeEnabled()
  await changeFirstNote(page)
  await button(page, 'Save note').click()
  await expect(modal(page).getByRole('alert')).toContainText('This item changed')
  await expect(modal(page).getByLabel('Title')).toHaveValue('Local title')
  expect((await read(page)).notes[0].text).toBe('New text from another tab')
})

test('a backup review must be renewed after another tab commits', async ({ page, context }) => {
  await open(page)
  const other = await context.newPage()
  await open(other)
  await button(page, 'Restore backup').click()
  await modal(page)
    .locator('input[type=file]')
    .setInputFiles({
      name: 'backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(empty())),
    })
  const confirm = modal(page).getByRole('checkbox')
  await confirm.check()
  await name(other, 'Saved during review')
  const restore = modal(page).getByRole('button', { name: 'Restore backup', exact: true })
  await expect(restore).toBeDisabled()
  await expect(confirm).not.toBeChecked()
  await button(page, 'Review changes').click()
  await expect(modal(page)).toContainText('Current workspace')
  await expect(restore).toBeDisabled()
  await confirm.check()
  await restore.click()
  await expect(page).toHaveURL(/#\/brief$/)
  expect((await read(other)).tasks).toHaveLength(0)
  await expect(other.getByRole('status')).toContainText('Workspace restored in another tab.')
})

test('a reset in another tab leaves an open editor available for copying without publishing it', async ({
  page,
  context,
}) => {
  await editNote(page)
  await modal(page).locator('textarea').fill('Private unsaved note draft')
  const other = await context.newPage()
  await open(other)
  await button(other, 'Start fresh').click()
  await modal(other).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(modal(page).getByRole('alert')).toContainText('workspace was replaced')
  await expect(modal(page).locator('textarea')).toHaveValue('Private unsaved note draft')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => sessionStorage.setItem('copied', text) },
    })
  })
  await button(page, 'Copy draft').click()
  expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toContain('Private unsaved note draft')
  expect((await read(other)).notes).toHaveLength(0)
  page.once('dialog', (d) => d.accept())
  await button(page, 'Load latest').click()
  await expect(modal(page)).toHaveCount(0)
  await expect(page.getByText('No notes match your search.')).toHaveCount(0)
  expect((await read(page)).notes).toHaveLength(0)
})

test('a brief draft cannot be carried into a different workspace on Enter', async ({ page, context }) => {
  await open(page, 'brief')
  const input = page.getByLabel('Ask HQ anything')
  await input.fill('Before the workspace changed')
  const other = await context.newPage()
  await open(other)
  await button(other, 'Start fresh').click()
  await modal(other).getByRole('button', { name: 'Clear workspace' }).click()
  await expect(page.getByRole('alert')).toContainText('workspace was replaced')
  await input.press('Enter')
  await expect(input).toHaveValue('Before the workspace changed')
  expect((await read(other)).chats).toHaveLength(0)
})

test('a workspace only in memory remains usable with browser storage disabled', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage unavailable', 'SecurityError')
      },
    })
  })
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('only in this tab')
  await button(page, 'Skip setup').click()
  await expect(button(page, 'Skip setup')).toHaveCount(0)
  await open(page, 'notes')
  await button(page, 'Add note').click()
  await modal(page).getByLabel('Title').fill('Only here')
  await modal(page).locator('textarea').fill('Can still export')
  await button(page, 'Save note').click()
  await expect(modal(page)).toHaveCount(0)
  const copy = page.waitForEvent('download')
  await button(page, 'Export a copy').click()
  expect(readBackup(await readFile(await (await copy).path(), 'utf8')).notes[0].title).toBe('Only here')
})

test('a remote name change leaves an unsaved settings field intact until reviewed', async ({
  page,
  context,
}) => {
  await open(page)
  await page.getByLabel('Display name').fill('Draft display name')
  const other = await context.newPage()
  await open(other)
  await name(other, 'Remote name')
  await expect(page.getByRole('alert')).toContainText('This item changed')
  await expect(page.getByLabel('Display name')).toHaveValue('Draft display name')
  page.once('dialog', (d) => d.accept())
  await button(page, 'Load latest').click()
  await expect(page.getByLabel('Display name')).toHaveValue('Remote name')
})
