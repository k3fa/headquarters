import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { empty, sample } from '../src/sample'
import { readBackup } from '../src/validation'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const key = 'headquarters.workspace.v1'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog')
const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k)!, key)
const upload = (page: Page, buffer: Buffer) =>
  dialog(page)
    .locator('input[type=file]')
    .setInputFiles({ name: '日記.json', mimeType: 'application/json', buffer })
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex')

for (const issue of ['UTF-8', 'duplicate JSON keys']) {
  test(
    'invalid ' + issue + ' after a valid file clears the restore preview and leaves saved data alone',
    async ({ page }) => {
      const original = JSON.stringify(empty())
      const broken =
        issue === 'UTF-8'
          ? Buffer.concat([
              Buffer.from(original.split('"name":""')[0] + '"name":"'),
              Buffer.from([0xc3, 0x28]),
              Buffer.from('"' + original.split('"name":""')[1]),
            ])
          : Buffer.from(
              original.replace(
                '"notes":[]',
                '"notes":[{"id":"n","title":"保存","text":"内容","updated":"2026-12-14T00:00:00Z"}],"not\\u0065s":[]',
              ),
            )
      await page.goto('/#/settings')
      const saved = await stored(page)
      await button(page, 'Restore backup').click()
      const d = dialog(page)
      await upload(page, Buffer.from(original))
      await d.getByRole('checkbox').check()
      await upload(page, broken)
      await expect(d.getByRole('alert')).toContainText(issue)
      await expect(d.getByText('Backup contents')).toHaveCount(0)
      await expect(d.getByRole('checkbox')).toHaveCount(0)
      expect(await stored(page)).toBe(saved)
      await upload(page, Buffer.from('\ufeff' + original))
      await expect(d.getByRole('checkbox')).not.toBeChecked()
      await expect(d.getByRole('button', { name: 'Restore backup' })).toBeDisabled()
    },
  )
}

test('backup inventory includes records outside the five core collections and wraps at 320px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const seed = sample()
  const data = empty()
  data.posts = [
    { ...seed.posts[0], comments: [{ id: 'c1', text: '¡Hola!', created: seed.posts[0].created }] },
  ]
  data.career = seed.career.slice(0, 1)
  data.goals = seed.goals.slice(0, 1)
  data.projects = seed.projects.slice(0, 1)
  data.entries = seed.entries.slice(0, 1)
  data.history = [{ id: 'h1', title: '更新', created: seed.posts[0].created, page: 'career' }]
  const count = data.goals[0].milestones.length + data.projects[0].milestones.length
  await page.goto('/#/settings')
  await button(page, 'Restore backup').click()
  await upload(page, Buffer.from(JSON.stringify(data)))
  const d = dialog(page)
  async function checkCounts() {
    for (const label of [
      '1 Feed post',
      '1 Feed comment',
      '1 career entry',
      '1 goal',
      count + ' milestones',
      '1 notebook entry',
      '1 history entry',
    ])
      await expect(d).toContainText(label)
    expect(await d.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  }
  await checkCounts()
  await d.getByRole('checkbox').check()
  await d.getByRole('button', { name: 'Restore backup' }).click()
  await expect(page).toHaveURL(/#\/brief$/)
  await page.goto('/#/settings')
  await button(page, 'Export backup').click()
  await checkCounts()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Export backup')).toBeFocused()
})

test('large multilingual encrypted download restores intact after reset, unlock and reload', async ({
  page,
}) => {
  test.setTimeout(90000)
  const data = empty()
  data.profile.name = '有明'
  const body = 'e\u0301 🧑🏾‍🚀 東京 열매 العربية हिन्दी עברית 𐐷 {"id":"literal"} \n'
  data.notes = Array.from({ length: 1500 }, (_, i) => ({
    id: 'n' + i,
    title: '記録 ' + i,
    text: body.repeat(22) + i,
    updated: '2026-12-14T00:00:00.000Z',
  }))
  const raw = JSON.stringify(data)
  expect(Buffer.byteLength(raw)).toBeGreaterThan(3_000_000)
  const secret = 'مفتاح القمر · 流れ星 🌕'
  await page.goto('/#/settings')
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw })
  await page.reload()
  await button(page, 'Export backup').click()
  const d = dialog(page)
  await expect(d).toContainText('1500 notes')
  await d.getByLabel('Passphrase', { exact: true }).fill(secret)
  await d.getByLabel('Confirm passphrase').fill(secret)
  const pending = page.waitForEvent('download')
  await button(page, 'Download backup').click()
  const encrypted = await readFile(await (await pending).path())
  expect(encrypted.includes('有明')).toBe(false)
  expect(encrypted.includes(secret)).toBe(false)
  await button(page, 'Clear workspace').click()
  await d.getByRole('button', { name: 'Clear workspace' }).click()
  await expect(page).toHaveURL(/#\/brief$/)
  expect(readBackup(await stored(page)).notes).toHaveLength(0)
  await button(page, 'Settings').click()
  await button(page, 'Restore backup').click()
  await upload(page, encrypted)
  await d.getByLabel('Passphrase', { exact: true }).fill(secret)
  await button(page, 'Unlock backup').click()
  await expect(d).toContainText('1500 notes', { timeout: 15000 })
  await d.getByRole('checkbox').check()
  await d.getByRole('button', { name: 'Restore backup' }).click()
  await expect(page).toHaveURL(/#\/brief$/)
  await page.reload()
  await expect(page.locator('h1')).toContainText('有明')
  expect(digest(JSON.stringify(readBackup(await stored(page))))).toBe(digest(raw))
})

test('oversized changes keep the last valid save and a recovery copy even if the first download fails', async ({
  page,
}) => {
  test.setTimeout(60000)
  const data = empty()
  data.notes = Array.from({ length: 40 }, (_, i) => ({
    id: 'n' + i,
    title: '記録 ' + i,
    text: i === 39 ? '' : '緑'.repeat(100000),
    updated: '2026-12-14T00:00:00.000Z',
  }))
  data.notes[39].text = '日'.repeat(4_000_000 - JSON.stringify(data).length)
  const raw = JSON.stringify(data)
  await page.goto('/#/settings')
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw })
  await page.reload()
  await page.getByLabel('Display name').fill('Pine')
  await button(page, 'Save').click()
  const warning = page.getByRole('alert')
  await expect(warning).toContainText('4,000,000')
  await page.evaluate(() => {
    const create = URL.createObjectURL
    URL.createObjectURL = () => {
      URL.createObjectURL = create
      throw new Error('Synthetic failed download')
    }
  })
  await button(page, 'Export a copy').click()
  await expect(warning).toContainText('Couldn’t export a copy.')
  const pending = page.waitForEvent('download')
  await button(page, 'Export a copy').click()
  const copy = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  await expect(warning).not.toContainText('Couldn’t export a copy.')
  expect(copy.profile.name).toBe('Pine')
  expect(copy.notes).toHaveLength(40)
  await button(page, 'Export backup').click()
  const d = dialog(page)
  await d.getByRole('radio', { name: /Plain JSON/ }).check()
  await button(page, 'Download backup').click()
  await expect(d.getByRole('alert')).toContainText('Couldn’t export the backup.')
  await page.keyboard.press('Escape')
  await button(page, 'Try saving again').click()
  await expect(warning).toContainText('4,000,000')
  expect(digest(await stored(page))).toEqual(digest(raw))
})
