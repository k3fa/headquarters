import { test, expect, type Page } from '@playwright/test'
import { empty } from '../src/sample'
import type { Data } from '../src/types'

const current = (page: Page): Promise<Data> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!))
const file = (name: string, text: string) => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(text),
})
const message = file(
  'résumé.eml',
  [
    'From: Windmill Club <hello@example.invalid>',
    'Subject: Rehearsal 🌊',
    'Message-Id: <secret-key@fixture.invalid>',
    'Date: Thu, 12 Sep 2024 13:53:00 +0000',
    'Content-Type: multipart/mixed; boundary="parts"',
    '',
    '--parts',
    'Content-Type: text/html; charset=UTF-8',
    '',
    '<h1>New room</h1><p>Meet at the fountain.</p>',
    '<img src="https://tracker.invalid/image" onerror="document.title=123">',
    '<script>fetch("https://tracker.invalid/exec")</script>',
    '--parts',
    'Content-Type: text/plain; name="private.txt"',
    'Content-Disposition: attachment',
    '',
    'hidden attachment',
    '--parts--',
  ].join('\r\n'),
)
const events = file(
  'trip.ics',
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:synthetic-event\r\nDTSTART;VALUE=DATE:20261231\r\nSUMMARY:Meet at pier\r\nEND:VEVENT\r\nEND:VCALENDAR',
)
const dialog = (page: Page) => page.getByRole('dialog')
const input = (page: Page) => dialog(page).locator('input[type=file]')
const row = (page: Page, name: RegExp) => page.getByRole('button', { name })
test('email and calendar shortcuts reject mismatched files and ignore tracking markup and attachments', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 660 })
  const requests: string[] = []
  await page.route('https://**', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  await page.goto('/')
  await row(page, /^Continue$/).click()
  await row(page, /^Continue$/).click()
  await row(page, /^Import email/).click()
  await expect(input(page)).toHaveAttribute('accept', '.eml')
  await input(page).setInputFiles(message)
  await expect(dialog(page)).toContainText('Meet at the fountain.')
  await expect(dialog(page)).not.toContainText('hidden attachment')
  await expect(dialog(page).locator('img,script,iframe')).toHaveCount(0)
  expect(await dialog(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  expect((await current(page)).notes).toEqual([])
  await input(page).setInputFiles(events)
  await expect(dialog(page).getByRole('alert')).toContainText('Choose an .eml')
  await expect(dialog(page)).not.toContainText('Meet at the fountain.')
  await input(page).setInputFiles(message)
  await row(page, /^Save note$/).click()
  await expect(dialog(page)).toHaveCount(0)
  const saved = await current(page)
  expect(saved.notes).toHaveLength(1)
  expect(saved.notes[0].title).toEqual('Rehearsal 🌊')
  expect(saved.notes[0].text).toContain('hello@example.invalid')
  expect(JSON.stringify(saved)).not.toMatch(/secret-key|hidden attachment|tracker.invalid/)
  expect(saved.setupStep).toBe('data')
  await row(page, /^Import calendar/).click()
  await expect(input(page)).toHaveAttribute('accept', '.ics')
  await input(page).setInputFiles(message)
  await expect(dialog(page).getByRole('alert')).toContainText('Choose an .ics')
  await input(page).setInputFiles(events)
  await expect(dialog(page)).toContainText('Meet at pier')
  await row(page, /^Import$/).click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await current(page)).events).toHaveLength(1)
  await page.reload()
  await row(page, /^Import file/).click()
  await input(page).setInputFiles(message)
  await expect(dialog(page)).toContainText('already in your workspace')
  await expect(row(page, /^Save note$/)).toBeDisabled()
  expect(requests).toEqual([])
})

test('Mac file alternative cancels a slow native read and leaves focus on the original control', async ({
  page,
}) => {
  await page.addInitScript((data) => {
    localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data))
    Object.defineProperty(navigator, 'userAgent', { value: 'HeadquartersMac/1' })
    Object.defineProperty(window, 'webkit', {
      value: {
        messageHandlers: {
          hqImport: {
            postMessage: () => new Promise((resolve) => Object.assign(window, { finishImport: resolve })),
          },
        },
      },
    })
  }, empty())
  await page.goto('/#/connections')
  await row(page, /^Connect Apple Mail/).click()
  await row(page, /^Preview selected messages$/).click()
  await expect(dialog(page)).toContainText('Reading selected messages')
  await row(page, /^Use an .eml file$/).click()
  await expect(input(page)).toHaveAttribute('accept', '.eml')
  await page.evaluate(() =>
    (window as unknown as { finishImport: (data: unknown) => void }).finishImport({
      messages: [{ id: 'old', from: 'x', received: '', subject: 'Late preview', text: 'Discarded' }],
      truncated: false,
    }),
  )
  await input(page).setInputFiles(message)
  await expect(dialog(page)).toContainText('Rehearsal')
  await expect(dialog(page)).not.toContainText('Late preview')
  await page.keyboard.press('Escape')
  await expect(row(page, /^Connect Apple Mail/)).toBeFocused()
  expect(await current(page)).toEqual(empty())
})
test('Mac without a native handler still has useful file shortcuts and never reports a connection', async ({
  page,
}) => {
  await page.addInitScript((data) => {
    localStorage.setItem('headquarters.workspace.v1', JSON.stringify(data))
    Object.defineProperty(navigator, 'userAgent', { value: 'HeadquartersMac/1' })
  }, empty())
  await page.goto('/#/connections')
  await expect(row(page, /^Import email/)).toBeVisible()
  await expect(row(page, /^Connect Apple/)).toHaveCount(0)
  await row(page, /^Import calendar/).click()
  await expect(input(page)).toHaveAttribute('accept', '.ics')
})
