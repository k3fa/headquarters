import { expect, test, type Page } from '@playwright/test'
import type { Data } from '../src/types'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true })
const stored = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!) as Data)
const draft = 'Add a task to review the synthetic launch brief tomorrow'

test.beforeEach(async ({ context, page }) => {
  // Both tabs use the local planner and an isolated, synthetic workspace.
  await context.route('https://**', (route) => route.abort())
  await context.route('**/api/headquarters/**', (route) =>
    route.fulfill({ json: { service: 'headquarters-v1', status: 'signed-out', accounts: [] } }),
  )
  await page.goto('/#/chat')
  await expect(button(page, 'Choose provider, Local planner')).toBeVisible()
})

async function loadLatest(page: Page, accept: boolean) {
  const [type] = await Promise.all([
    page.waitForEvent('dialog').then(async (dialog) => {
      if (accept) await dialog.accept()
      else await dialog.dismiss()
      return dialog.type()
    }),
    button(page, 'Load latest').click(),
  ])
  expect(type).toBe('confirm')
}

test('chat recovery holds an unsent draft for copying when another tab resets the workspace', async ({
  page,
  context,
}) => {
  await button(page, 'Plan my day').click()
  await expect(page.getByRole('log')).toContainText('Send revised copy to the team')
  await button(page, 'Add context 7 selected').click()
  await button(page, 'Clear all').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Choose individual notes').click()
  await dialog.getByRole('checkbox', { name: 'Atlas launch questions' }).check()
  await button(page, 'Use selection').click()
  await expect(button(page, 'Add context 1 selected')).toBeVisible()
  await editor(page).fill(draft)

  const other = await context.newPage()
  await other.goto('/#/settings')
  await button(other, 'Start fresh').click()
  await other.getByRole('dialog').getByRole('button', { name: 'Clear workspace' }).click()
  await expect(other).toHaveURL(/#\/brief$/)
  const replacement = await stored(other)
  expect(replacement.chats).toEqual([])
  const warning = page.getByRole('alert').filter({
    hasText: 'The workspace was replaced in another tab. Your unsaved drafts are still here.',
  })
  await expect(warning).toBeVisible()
  await expect(editor(page)).toHaveValue(draft)
  await expect(button(page, 'Add context 0 selected')).toBeVisible()
  await editor(page).press('Enter')
  await expect(editor(page)).toHaveValue(draft)
  await expect(page.getByRole('log')).not.toContainText(draft)
  expect(await stored(other)).toEqual(replacement)

  await loadLatest(page, false)
  await expect(warning).toBeVisible()
  await expect(editor(page)).toHaveValue(draft)
  // Capture writes inside the test. No real clipboard access or permissions.
  let copied = ''
  await page.exposeFunction('captureSyntheticDraft', (text: string) => {
    copied = text
  })
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: Reflect.get(window, 'captureSyntheticDraft') },
    })
  })
  const revised = draft + ' at noon'
  await editor(page).fill(revised)
  await button(page, 'Copy draft').click()
  await expect.poll(() => copied).toBe(revised)
  await button(page, 'Send message').click()
  await expect(editor(page)).toHaveValue(revised)
  await loadLatest(page, true)
  await expect(warning).toHaveCount(0)
  await button(page, 'AI chat').click()
  await expect(editor(page)).toHaveValue('')
  await expect(page.getByRole('log')).toHaveCount(0)
  await expect(button(page, 'Add context 7 selected')).toBeVisible()
  expect(await stored(other)).toEqual(replacement)
  await button(page, 'Plan my day').click()
  await expect(page.getByRole('log')).toContainText('You have no open tasks to tackle that day.')
  await expect(page.getByRole('log')).not.toContainText('Send revised copy to the team')
  expect((await stored(other)).chats).toHaveLength(1)
  await other.close()
})

test('chat recovery checks for an unseen workspace write before sending a draft', async ({ page }) => {
  await editor(page).fill(draft)
  const changed = await stored(page)
  changed.profile.name = 'Synthetic concurrent editor'
  // Reproduce the interval after a storage write but before the storage event arrives.
  await page.evaluate((data) => {
    localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data))
  }, changed)
  await editor(page).press('Enter')
  await expect(editor(page)).toHaveValue(draft)
  await expect(page.getByRole('log')).toHaveCount(0)
  expect(await stored(page)).toEqual(changed)
})
