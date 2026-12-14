import { test, expect, type Page } from '@playwright/test'
import { empty } from '../src/sample'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const saved = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!))
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const next = (page: Page) => button(page, 'Continue').click()

test('clean profile, offline setup, note, calendar and curated feed survive closing the page', async ({
  page,
  context,
}) => {
  const external: string[] = []
  await context.route('https://**', (route) => {
    external.push(route.request().url())
    return route.abort()
  })
  await page.goto('/')
  await expect(heading(page, 'Welcome to Headquarters')).toBeFocused()
  expect(await saved(page)).toEqual({ ...empty(), setupStep: 'profile' })
  await page.getByLabel('Display name (optional)').fill('Sky 月')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Choose a chat provider')).toBeFocused()
  await page.reload()
  await expect(heading(page, 'Choose a chat provider')).toBeVisible()
  await button(page, 'Back').click()
  await expect(page.getByLabel('Display name (optional)')).toHaveValue('Sky 月')
  await next(page)
  await next(page)
  await expect(heading(page, 'Bring in your information')).toBeVisible()
  await page.getByRole('button', { name: /Add note/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill('Reading list')
  await dialog.getByRole('textbox', { name: 'Note', exact: true }).fill('A new idea 📚')
  await button(page, 'Save note').click()
  await page.getByRole('button', { name: /Import file/ }).click()
  const ics =
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:synthetic-hq\r\nDTSTART:20260714T120000\r\nDTEND:20260714T130000\r\nSUMMARY:Reading club\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'club.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) })
  await button(page, 'Import').click()
  await expect(page.getByText('1 note · 1 calendar event')).toBeVisible()
  await next(page)
  await page.getByRole('checkbox', { name: 'Personal' }).check()
  await button(page, 'Add from notes').click()
  await dialog.getByRole('button', { name: /Add to feed/ }).click()
  await button(page, 'Done').click()
  await page.reload()
  await expect(page.getByRole('checkbox', { name: 'Personal' })).toBeChecked()
  await button(page, 'Open my brief').click()
  await expect(page.locator('.view-brief')).toBeVisible()
  const result = await saved(page)
  expect(result.setupStep).toBeUndefined()
  expect(result.profile.name).toBe('Sky 月')
  expect(result.sample).toBe(false)
  expect(result.tasks).toEqual([])
  expect(result.events.map((e: { title: string }) => e.title)).toEqual(['Reading club'])
  expect(result.feedPreferences).toEqual(['Personal'])
  expect(result.posts.map((p: { title: string }) => p.title)).toEqual(['Reading list'])
  await page.close()
  const fresh = await context.newPage()
  await fresh.goto('/')
  await expect(fresh.locator('.view-brief')).toBeVisible()
  expect(await saved(fresh)).toEqual(result)
  expect(external).toEqual([])
})
test('skip and review stay local and never reset existing data', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Display name (optional)').fill('Sky')
  await button(page, 'Skip setup').click()
  await expect(page.locator('.view-brief')).toBeVisible()
  await page.goto('/#/settings')
  await button(page, 'Review setup').click()
  await expect(button(page, 'Restore backup')).toHaveCount(0)
  await page.reload()
  await expect(heading(page, 'Your profile')).toBeVisible()
  await page.getByLabel('Display name (optional)').fill('River')
  await button(page, 'Close setup').click()
  await expect(heading(page, 'Settings')).toBeVisible()
  await expect(page.getByLabel('Display name')).toHaveValue('River')
  await page.reload()
  await expect(heading(page, 'Settings')).toBeVisible()
  const result = await saved(page)
  expect(result.setupStep).toBeUndefined()
  expect(result.setupReview).toBeUndefined()
  expect(result.sample).toBe(false)
})
test('restore during onboarding requires review and opens a real workspace', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Restore backup').click()
  const backup = empty()
  backup.profile.name = 'Existing workspace'
  backup.feedPreferences = ['Projects']
  backup.setupStep = 'data'
  const dialog = page.getByRole('dialog')
  await dialog
    .locator('input[type=file]')
    .setInputFiles({
      name: 'workspace.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    })
  const apply = dialog.getByRole('button', { name: 'Restore backup' })
  await expect(heading(page, 'Backup contents')).toBeVisible()
  await expect(apply).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await apply.click()
  await expect(page.locator('.view-brief')).toBeVisible()
  await page.reload()
  await expect(page.locator('.view-brief')).toBeVisible()
  expect(await saved(page)).toMatchObject({
    profile: { name: 'Existing workspace' },
    feedPreferences: ['Projects'],
  })
})
test('existing workspaces bypass setup, including an empty one', async ({ page }) => {
  await page.addInitScript(
    (data) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data)),
    empty(),
  )
  await page.goto('/#/feed')
  await expect(page.locator('.view-feed')).toBeVisible()
  expect(await saved(page)).toEqual(empty())
})
test('320px and desktop setup are keyboard navigable with no shell shortcuts', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 595 })
  await page.goto('/')
  await expect(heading(page, 'Welcome to Headquarters')).toBeFocused()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  for (let i = 0; i < 4; i++) {
    await expect(page.getByText('Step ' + (i + 1) + ' of 4')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (i !== 3) {
      await button(page, 'Continue').focus()
      await page.keyboard.press('Enter')
    }
  }
  await page.setViewportSize({ width: 1280, height: 846 })
  await expect(page.getByRole('listitem').filter({ hasText: 'Feed' })).toHaveAttribute('aria-current', 'step')
  await button(page, 'Open my brief').click()
  await expect(page.locator('.view-brief')).toBeVisible()
})
