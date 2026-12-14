import { expect, test, type Locator, type Page } from '@playwright/test'
import { sampleWorkspace } from './sampleWorkspace'

test.use({ storageState: sampleWorkspace() })

function button(root: Page | Locator, name: string) {
  return root.getByRole('button', { name, exact: true })
}

type Editor = {
  area: string
  path: string
  trigger?: string
  field: string
}

const project = {
  area: 'project',
  path: 'projects/atlas',
  trigger: 'Edit project',
  field: 'Project name',
}
const goal = { area: 'goal', path: 'leadership/feedback', trigger: 'Edit goal', field: 'Goal' }
const profile = { area: 'profile', path: 'career', trigger: 'Edit profile', field: 'Bio' }
const career = { area: 'career entry', path: 'career', trigger: 'Product designer', field: 'Summary' }
const reflection = {
  area: 'reflection',
  path: 'leadership/feedback',
  trigger: 'Leave room for quiet feedback',
  field: 'Reflection',
}

async function openEditor(page: Page, editor: Editor) {
  await page.goto('/#/' + editor.path)
  if (editor.trigger) await button(page.getByRole('main'), editor.trigger).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox', { name: editor.field, exact: true })).toBeVisible()
  return dialog
}

async function expectProtected(dialog: Locator, editor: Editor, deleted = false) {
  const message = deleted ? 'was deleted' : 'changed'
  await expect(dialog.getByRole('alert')).toContainText(
    'This item ' + message + ' in another tab. Your edits are still here.',
  )
  await expect(dialog.getByRole('textbox', { name: editor.field, exact: true })).toHaveValue(
    'Draft in first tab',
  )
  await expect(button(dialog, 'Copy text')).toBeVisible()
  for (const label of ['Save', 'Delete', 'Confirm delete', 'Save as copy']) {
    await expect(button(dialog, label)).toHaveCount(0)
  }
  // A stale submit must also be rejected by the handler independently of button visibility.
  await dialog.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(dialog.getByRole('textbox', { name: editor.field, exact: true })).toHaveValue(
    'Draft in first tab',
  )
}

for (const editor of [project, career, profile, goal, reflection]) {
  test(
    editor.area + ' preserves a stale draft and loads the latest saved version on confirmation',
    async ({ page, context }) => {
      const first = await openEditor(page, editor)
      await first.getByRole('textbox', { name: editor.field, exact: true }).fill('Draft in first tab')
      if (editor === project) {
        await button(first, 'Delete').click()
        await expect(button(first, 'Confirm delete')).toBeVisible()
      }
      const other = await context.newPage()
      const second = await openEditor(other, editor)
      await second.getByRole('textbox', { name: editor.field, exact: true }).fill('Latest from second tab')
      await button(second, 'Save').click()
      await expect(second).toHaveCount(0)
      await expectProtected(first, editor)
      page.once('dialog', (prompt) => prompt.accept())
      await button(first, 'Load latest').click()
      await expect(first.getByRole('textbox', { name: editor.field, exact: true })).toHaveValue(
        'Latest from second tab',
      )
      await expect(button(first, 'Save')).toBeEnabled()
      await first.getByRole('textbox', { name: editor.field, exact: true }).fill('Reviewed version')
      await button(first, 'Save').click()
      await expect(first).toHaveCount(0)
      await page.reload()
      await expect(page.getByRole('main')).toContainText('Reviewed version')
    },
  )
}

for (const editor of [
  project,
  goal,
  { area: 'career deep link', path: 'career/design', field: 'Summary' },
  { area: 'notebook deep link', path: 'leadership/reflection', field: 'Reflection' },
]) {
  test(
    editor.area + ' holds the original draft across remote deletion and a cancelled close',
    async ({ page, context }) => {
      const first = await openEditor(page, editor)
      await first.getByRole('textbox', { name: editor.field, exact: true }).fill('Draft in first tab')
      const other = await context.newPage()
      const second = await openEditor(other, editor)
      await button(second, 'Delete').click()
      await button(second, 'Confirm delete').click()
      await expect(second).toHaveCount(0)
      await expectProtected(first, editor, true)
      await expect(button(first, 'Load latest')).toHaveCount(0)
      page.once('dialog', (prompt) => prompt.dismiss())
      await page.keyboard.press('Escape')
      await expect(first.getByRole('textbox', { name: editor.field, exact: true })).toHaveValue(
        'Draft in first tab',
      )
      page.once('dialog', (prompt) => prompt.accept())
      await button(first, 'Discard edits').click()
      await expect(first).toHaveCount(0)
      await page.reload()
      await expect(page.getByRole('main')).not.toContainText('Draft in first tab')
    },
  )
}

test('changes to a separate record leave a project editor usable and preserve both saved records', async ({
  page,
  context,
}) => {
  const first = await openEditor(page, project)
  await first.getByLabel('Project name').fill('First tab project')
  const other = await context.newPage()
  const second = await openEditor(other, profile)
  await second.getByLabel('Name', { exact: true }).fill('Second tab display name')
  await button(second, 'Save').click()
  await expect(page.locator('.profile-name')).toContainText('Second tab display name')
  await button(first, 'Save').click()
  await expect(first).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('main')).toContainText('First tab project')
  await expect(page.locator('.profile-name')).toContainText('Second tab display name')
})
