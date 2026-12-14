import { test, expect, type Page } from '@playwright/test'
import type { Data } from '../src/types'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const name = 'Water the rosemary'
const key = 'headquarters.workspace.v1'
const read = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)!) as Data, key)
const apply = (page: Page) => page.getByRole('button', { name: 'Apply changes', exact: true })

async function start(page: Page, request = 'Add a task called ' + name + ' tomorrow at 9 AM') {
  await page.goto('/#/chat')
  await page.getByRole('textbox', { name: 'Message' }).fill(request)
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(apply(page)).toBeVisible()
  return (await read(page)).chats[0].id
}

test('two tabs accepting a proposal together can only apply the task once', async ({ context, page }) => {
  const id = await start(page)
  const other = await context.newPage()
  await other.goto('/#/chat/' + id)
  await expect(apply(other)).toBeVisible()
  // Hold both clients between the click and their commits. Release together.
  await page.evaluate(
    (k) =>
      new Promise<void>((ready) => {
        void navigator.locks.request(
          k,
          () =>
            new Promise<void>((unlock) => {
              document.addEventListener('permit', () => unlock(), { once: true })
              ready()
            }),
        )
      }),
    key,
  )
  await Promise.all([apply(page).click(), apply(other).click()])
  await expect(apply(page)).toBeDisabled()
  await expect(apply(other)).toBeDisabled()
  await page.evaluate(() => document.dispatchEvent(new Event('permit')))
  for (const tab of [page, other]) {
    await expect(tab.getByText('Changes applied', { exact: true })).toBeVisible()
    const data = await read(tab)
    expect(data.tasks.filter((t) => t.title === name)).toHaveLength(1)
    expect(data.history.filter((h) => h.title === 'Applied 1 change from Chat')).toHaveLength(1)
  }
})
test('failed storage during approval leaves proposal and workspace intact', async ({ page }) => {
  await start(page)
  const before = await read(page)
  await page.evaluate((k) => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === k) throw new DOMException('Test quota reached', 'QuotaExceededError')
      original.call(this, key, value)
    }
  }, key)
  await apply(page).click()
  await expect(page.getByText(/couldn’t save that review/i)).toBeVisible()
  await expect(apply(page)).toBeEnabled()
  await expect(page.getByText('Changes applied', { exact: true })).toHaveCount(0)
  expect(await read(page)).toEqual(before)
  await page.goto('/#/plan')
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
})
test('edit reviews become stale if the task changes on another device tab before approval', async ({
  page,
  context,
}) => {
  await start(page, 'Move Review homepage concepts to tomorrow at 2 PM')
  const other = await context.newPage()
  await other.goto('/#/plan')
  await other.evaluate((k) => {
    const data = JSON.parse(localStorage.getItem(k)!) as Data
    const task = data.tasks.find((t) => t.title === 'Review homepage concepts')!
    task.notes = 'Edited on the other tab'
    localStorage.setItem(k, JSON.stringify(data))
  }, key)
  await expect(page.getByText('Outdated suggestion', { exact: true })).toBeVisible()
  await expect(apply(page)).toHaveCount(0)
  const before = await read(page)
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page.getByText('Changes discarded', { exact: true })).toBeVisible()
  expect((await read(other)).tasks).toEqual(before.tasks)
})
