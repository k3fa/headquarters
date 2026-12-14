import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { readBackup } from '../src/validation'
import { empty } from '../src/sample'
import { sampleState } from './sampleWorkspace'

async function exportCopy(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Export backup' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /Plain JSON/ }).check()
  const pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download backup' }).click()
  return readBackup(await readFile(await (await pending).path(), 'utf8'))
}

test('generated chat and note titles keep only complete characters in the exported backup', async ({
  page,
  baseURL,
}) => {
  await page.context().setStorageState(sampleState(baseURL))
  // The chat title starts at "Note: " and the note title starts after that prefix.
  const start = '緑'.repeat(69)
  const noteTitle = start + '🌱' + '原'.repeat(8)
  const body = noteTitle + '🦜飛ぶ'
  await page.goto('/#/chat')
  const field = page.getByLabel('Message', { exact: true })
  await field.fill('Note: ' + body)
  await field.press('Enter')
  await page.getByRole('button', { name: 'Apply changes' }).click()
  await expect(page.getByText('Changes applied')).toBeVisible()
  await page.reload()
  const copy = await exportCopy(page)
  expect(copy.chats[0].messages[0].content).toEqual('Note: ' + body)
  expect(copy.notes[0].text).toEqual(body)
  expect(copy.chats[0].title).toEqual('Note: ' + start)
  expect(copy.notes[0].title).toEqual(noteTitle)
})

test('completing a long restored task never leaves half a character in history', async ({ page }) => {
  const data = empty()
  const prefix = 'Completed “'
  const start = '見'.repeat(499 - prefix.length)
  const title = start + '🧠記録'
  data.tasks.push({
    id: 'long-task',
    title,
    date: '',
    time: '',
    priority: false,
    status: 'Next',
    projectId: '',
    notes: '',
    url: '',
  })
  await page.addInitScript((raw) => {
    if (!localStorage.getItem('headquarters.workspace.v1'))
      localStorage.setItem('headquarters.workspace.v1', raw)
  }, JSON.stringify(data))
  await page.goto('/#/plan')
  await page.getByRole('checkbox', { name: 'Complete ' + title }).click()
  await expect(page.getByText('Task completed')).toBeVisible()
  const copy = await exportCopy(page)
  expect(copy.tasks[0].title).toBe(title)
  expect(copy.history[0].title).toBe(prefix + start)
})
