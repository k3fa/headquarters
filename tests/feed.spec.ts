import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from '@playwright/test'
import { empty, sample } from '../src/sample'
import { sampleState } from './sampleWorkspace'
import type { Data, Post } from '../src/types'

const day = '2026-03-09'
const now = day + 'T12:00:00.000Z'

test.use({ timezoneId: 'UTC' })

async function openWorkspace(page: Page, route: string, data?: Data, runningClock = false) {
  if (runningClock) await page.clock.install({ time: new Date(now) })
  else await page.clock.setFixedTime(new Date(now))
  if (data)
    await page.addInitScript((snapshot) => {
      const key = 'headquarters.workspace.v1'
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(snapshot))
    }, data)
  await page.goto('/#/' + route)
  await expect(page.getByRole('main')).toBeVisible()
}

const entry = (id: string, options: Partial<Post> = {}): Post => ({
  id,
  title: 'Entry ' + id,
  body: 'Read this first.',
  source: 'Notebook',
  category: 'Personal',
  created: now,
  url: '',
  hidden: false,
  saved: false,
  read: false,
  comments: [],
  ...options,
})

test('Feed filters, read order, direct links and keyboard return focus', async ({ page }) => {
  const data = empty()
  data.posts = [
    entry('new', { source: 'Project research', category: 'Projects' }),
    entry('older', { saved: true, body: 'A café on the corner', created: day + 'T10:00:00Z' }),
    entry('hidden', { saved: true, hidden: true }),
  ]
  await openWorkspace(page, 'brief', data)
  const fromFeed = page.getByRole('region', { name: 'From your feed' })
  await expect(fromFeed.getByRole('heading')).toContainText('2')
  await expect(fromFeed).not.toContainText('Entry hidden')
  await fromFeed.getByRole('button', { name: /view all/i }).click()

  const main = page.getByRole('main')
  const posts = main.getByRole('article')
  await expect(posts).toHaveCount(2)
  await expect(posts.first()).toContainText('Entry new')
  await posts.first().getByRole('button', { name: 'Entry new', exact: true }).press('Enter')
  await expect(page).toHaveURL(/#\/feed\/new$/)
  await expect(main.getByRole('heading', { name: 'Entry new' })).toBeFocused()
  await page.goBack()
  await expect(main.getByRole('button', { name: 'Entry new', exact: true })).toBeFocused()
  await expect(posts.first()).toContainText('Entry older')
  await main.getByRole('button', { name: 'Latest' }).click()
  await expect(posts.first()).toContainText('Entry new')
  await main.getByLabel('Category').selectOption('Projects')
  await main.getByLabel('Source or visibility').selectOption({ label: 'Project research' })
  await expect(posts).toHaveCount(1)
  await page.reload()
  await expect(main.getByLabel('Category')).toHaveValue('Projects')
  await expect(main.getByLabel('Source or visibility')).toHaveValue('source/Project research')
  await expect(page).not.toHaveURL(/research/i)
  await main.getByLabel('Search feed').fill('does not match')
  await expect(main).toContainText('No entries match')
  await main.getByRole('button', { name: 'Clear filters' }).click()
  await main.getByRole('button', { name: 'Saved' }).click()
  await main.getByLabel('Search feed').fill('cafe')
  await expect(posts).toHaveCount(1)
  await expect(posts.first()).toContainText('Entry older')
  await main.getByRole('button', { name: 'Entry older', exact: true }).click()
  await main.getByRole('button', { name: 'Back to feed' }).click()
  await expect(main.getByLabel('Search feed')).toHaveValue('cafe')
  await expect(main.getByRole('button', { name: 'Saved' })).toHaveAttribute('aria-pressed', 'true')
})

test('Local entries support safe sources, editing, hiding, undo, restore and confirmed deletion', async ({
  page,
}) => {
  await openWorkspace(page, 'feed', empty())
  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')
  const more = main.getByRole('button', { name: 'More actions' })
  const visibility = main.getByLabel('Source or visibility')
  const title = 'Workshop notes'
  await main.getByRole('button', { name: 'Add entry', exact: true }).click()
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByLabel('Category').selectOption('Interests')
  await dialog.getByLabel('Source', { exact: true }).fill('Design group')
  await dialog.getByLabel(/Source URL/).fill('https://name:secret@example.invalid/')
  await dialog.getByLabel('Text').fill('A <b>local</b> observation.')
  await dialog.getByRole('button', { name: 'Add entry' }).click()
  await expect(dialog.getByRole('alert')).toContainText('username')
  await dialog.getByLabel(/Source URL/).fill('https://example.invalid/workshop')
  await dialog.getByRole('button', { name: 'Add entry' }).click()
  await expect(main.getByRole('heading', { name: title })).toBeVisible()
  await expect(main.getByRole('link', { name: 'Open source' })).toHaveAttribute(
    'href',
    'https://example.invalid/workshop',
  )
  await expect(main).toContainText('A <b>local</b> observation.')
  await main.getByRole('button', { name: 'Save ' + title }).click()
  await page.reload()
  await expect(main.getByRole('button', { name: 'Saved ' + title })).toHaveAttribute('aria-pressed', 'true')
  await main.getByRole('button', { name: 'Mark unread' }).click()
  await expect(main.getByRole('button', { name: 'Mark read' })).toBeVisible()
  await more.press('Enter')
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()
  await more.click()
  await main.getByRole('button', { name: 'Edit entry' }).click()
  await dialog.getByLabel('Text').fill('Updated text')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(main).toContainText('Updated text')

  await more.click()
  await main.getByRole('button', { name: 'Hide entry' }).click()
  await expect(main.getByRole('article')).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await main.getByRole('button', { name: title, exact: true }).click()
  await more.click()
  await main.getByRole('button', { name: 'Hide entry' }).click()
  await visibility.selectOption({ label: 'Hidden' })
  await page.reload()
  await main.getByRole('button', { name: title, exact: true }).click()
  await more.click()
  await main.getByRole('button', { name: 'Unhide entry' }).click()
  await expect(main.getByRole('article')).toHaveCount(0)
  await main.getByRole('button', { name: 'Clear filters' }).click()
  await main.getByRole('button', { name: title, exact: true }).click()
  await more.click()
  await main.getByRole('button', { name: 'Delete entry' }).click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(more).toBeFocused()
  await more.click()
  await main.getByRole('button', { name: 'Delete entry' }).click()
  await dialog.getByRole('button', { name: 'Delete entry' }).click()
  await page.reload()
  await expect(main).toContainText('Save links and updates here. You choose what goes into your feed.')
})

test('Feed stages preferred categories, applies them to the brief and keeps Latest chronological', async ({
  page,
}) => {
  const data = empty()
  data.posts = [
    entry('recent'),
    entry('favorite', { category: 'Interests', created: day + 'T09:00:00Z' }),
    entry('hidden', { category: 'Interests', hidden: true }),
  ]
  await openWorkspace(page, 'feed', data)
  const customize = page.getByRole('button', { name: 'Customize' })
  const dialog = page.getByRole('dialog', { name: 'Customize feed' })
  const interests = dialog.getByRole('checkbox', { name: 'Interests' })
  const first = page.locator('article').first()
  await expect(first).toContainText('Entry recent')
  await customize.click()
  await interests.check()
  await expect(first).toContainText('Entry recent')
  await page.keyboard.press('Escape')
  await expect(customize).toBeFocused()
  await customize.click()
  await expect(interests).not.toBeChecked()
  await interests.press('Space')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(first).toContainText('Entry favorite')
  await page.reload()
  await expect(first).toContainText('Entry favorite')
  await page.getByRole('button', { name: 'Add entry' }).click()
  const editor = page.getByRole('dialog', { name: 'Add entry' })
  await expect(editor.getByLabel('Category')).toHaveValue('Interests')
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Latest' }).click()
  await expect(first).toContainText('Entry recent')
  await page.goto('/#/brief')
  const feed = page.getByRole('region', { name: 'From your feed' })
  await expect(feed.locator('.feed-row').first()).toContainText('Entry favorite')
  await expect(feed).not.toContainText('Entry hidden')
})

test('Customize feed protects a stale selection and reloads the saved choices on narrow screens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 })
  await openWorkspace(page, 'feed', empty())
  const other = await page.context().newPage()
  await openWorkspace(other, 'feed')
  const dialog = page.getByRole('dialog', { name: 'Customize feed' })
  for (const tab of [page, other]) await tab.getByRole('button', { name: 'Customize' }).click()
  await dialog.getByRole('checkbox', { name: 'Interests' }).check()
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await other.getByRole('checkbox', { name: 'Projects' }).check()
  await other.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Feed preferences changed elsewhere')
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Load latest' }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Projects' })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Interests' })).not.toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Projects' }).uncheck()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Customize' }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Projects' })).toBeChecked()
})

test('Setup copies only explicitly chosen notes into the feed and keeps their originals', async ({
  page,
}) => {
  const data = empty()
  data.setupStep = 'feed'
  data.notes = Array.from({ length: 51 }, (_, i) => ({
    id: 'note' + i,
    title: i === 50 ? 'Café 集合' : 'Note ' + i,
    text: 'Private discussion ' + i,
    source: 'Synthetic.txt',
    updated: now,
  }))
  data.posts = [entry('hidden', { title: 'Note 0', body: data.notes[0].text, hidden: true })]
  await page.setViewportSize({ width: 320, height: 640 })
  await openWorkspace(page, 'brief', data)
  const add = page.getByRole('button', { name: 'Add from notes' })
  await add.click()
  const dialog = page.getByRole('dialog', { name: 'Add from notes' })
  await expect(dialog.getByRole('button', { name: 'Added Note 0' })).toBeDisabled()
  await expect(dialog).not.toContainText('Café 集合')
  await dialog.getByRole('button', { name: 'Show more' }).click()
  await expect(dialog).toContainText('Café 集合')
  await dialog.getByLabel('Search notes').fill('cafe\u0301')
  await expect(dialog.locator('.hq-note')).toHaveCount(1)
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: /Add to feed/ }).click()
  await expect(dialog.getByRole('button', { name: 'Added Café 集合' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(add).toBeFocused()
  await page.reload()
  await expect(page.getByText('1 entry in your feed.')).toBeVisible()
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem('headquarters.workspace.v1')!) as Data,
  )
  expect(saved.notes).toEqual(data.notes)
  expect(saved.posts).toHaveLength(2)
  expect(saved.posts[0]).toMatchObject({
    title: 'Café 集合',
    body: 'Private discussion 50',
    category: 'Personal',
    source: 'Notes',
  })
  expect(saved.posts[1]).toEqual(data.posts[0])
})

test('Comment drafts stay local and submitted comments can be edited, deleted and restored', async ({
  page,
}) => {
  const data = empty()
  data.posts.push(entry('notes'))
  await openWorkspace(page, 'feed', data)
  const main = page.getByRole('main')
  const input = main.getByLabel('Add a comment')
  const comments = main.getByRole('button', { name: /comments? on Entry notes/i })
  await comments.click()
  await expect(input).toBeFocused()
  await input.fill('Follow up tomorrow')
  await page.goBack()
  await expect(comments).toContainText('0')
  await page.goForward()
  await expect(input).toHaveValue('Follow up tomorrow')
  await main.getByRole('button', { name: 'Add comment' }).click()
  await expect(input).toHaveValue('')
  await main.getByRole('button', { name: 'Edit', exact: true }).click()
  await main.getByLabel('Edit comment').fill('Follow up today')
  await main.getByRole('button', { name: 'Save comment' }).click()
  await page.reload()
  await expect(main).toContainText('Follow up today')
  await main.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(main).not.toContainText('Follow up today')
  await page.getByRole('button', { name: 'Undo' }).click()
  await main.getByRole('button', { name: 'Back to feed' }).click()
  await expect(comments).toContainText('1')
  await main.getByLabel('Search feed').fill('Follow up today')
  await expect(main.getByRole('article')).toHaveCount(1)
})

test('Attention updates on the live clock and on focus without editing the workspace', async ({ page }) => {
  const data = empty()
  data.events = ['12:45', '13:00'].map((time, i) => ({
    id: 'live' + i,
    title: 'Session ' + i,
    time,
    date: day,
    duration: 30,
    location: '',
    notes: '',
    color: 'blue',
  }))
  await openWorkspace(page, 'brief', data, true)
  const needs = page.getByRole('region', { name: 'Needs attention' })
  await expect(needs).toContainText('1:00 PM')
  await page.clock.fastForward(61 * 60 * 1000)
  await expect(needs).toContainText('In progress')
  await needs.getByRole('button', { name: /view all/i }).click()
  const main = page.getByRole('main')
  await expect(main).toContainText('In progress')
  await expect(main.getByRole('button', { name: '12:45 PM · Session 0' })).toBeVisible()
  await page.clock.setSystemTime(new Date(day + 'T13:15:00Z'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(main).toContainText('You’re caught up for today')
  await expect(main).not.toContainText('Session 0')
})

test('Attention opens source editors, persists dismissal and resolves conflicts after a schedule change', async ({
  page,
}) => {
  const data = empty()
  data.tasks = [
    {
      id: 'late',
      title: 'Overdue task',
      date: '2026-03-08',
      time: '',
      status: 'Next',
      priority: true,
      notes: '',
      projectId: '',
      url: '',
    },
  ]
  data.events = ['13:00', '13:15'].map((time, i) => ({
    id: 'e' + i,
    title: 'Review ' + i,
    date: day,
    time,
    duration: 30,
    location: '',
    notes: '',
    color: 'blue',
  }))
  await openWorkspace(page, 'brief', data)
  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')
  const needs = page.getByRole('region', { name: 'Needs attention' })
  await expect(needs.getByRole('heading')).toContainText('2')
  await needs.getByRole('button', { name: /view all/i }).click()
  const dismiss = main.getByRole('button', { name: 'Dismiss Overdue task' })
  await dismiss.click()
  await expect(dismiss).not.toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  await dismiss.click()
  await page.reload()
  await main.getByRole('button', { name: /Show dismissed/ }).click()
  await main.getByRole('button', { name: 'Restore Overdue task' }).click()
  await main.getByRole('button', { name: /^Overdue task/ }).click()
  await dialog.getByLabel('Status').selectOption('Done')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(main).not.toContainText('Overdue task')
  await main.getByRole('button', { name: /1:15 PM · Review 1/ }).click()
  await dialog.getByLabel('Start time').fill('13:30')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(main).toContainText('You’re caught up for today')
})

test('Updates and History retain separate time scopes, filters and read status', async ({ page }) => {
  const data = empty()
  data.history = [
    { id: 'new', title: 'Changed an entry', created: now, page: 'feed' },
    { id: 'old', title: 'Finished a project', created: '2026-03-02T23:59:00Z', page: 'projects' },
  ]
  await openWorkspace(page, 'updates', data)
  const main = page.getByRole('main')
  const read = main.getByRole('button', { name: 'Mark all read' })
  const badge = page.getByRole('button', { name: 'Updates, unread items' })
  await expect(badge).toBeVisible()
  await expect(main).toContainText('Changed an entry')
  await expect(main).not.toContainText('Finished a project')
  await read.click()
  await expect(badge).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(badge).toBeVisible()
  await read.click()
  await page.reload()
  await expect(read).toBeDisabled()
  await main.getByRole('button', { name: 'View all history' }).click()
  await main.getByLabel('Filter by area').selectOption('projects')
  await main.getByLabel('Search history').fill('2026-03-02')
  await expect(main).toContainText('Finished a project')
  await expect(main).not.toContainText('Changed an entry')
  await main.getByRole('button', { name: 'Clear filters' }).click()
  await expect(main).toContainText('Changed an entry')
})

test('Long content stays within the viewport in dark mode at phone widths', async ({ page }) => {
  const data = empty()
  const long = 'W'.repeat(470)
  data.theme = 'dark'
  data.posts.push(entry('very-long', { title: long, source: long, body: long }))
  data.tasks.push({
    id: 'task',
    title: long,
    date: day,
    time: '',
    status: 'Waiting',
    priority: true,
    projectId: '',
    url: '',
    notes: '',
  })
  data.history.push({ id: 'act', title: long, page: 'feed', created: now })
  await openWorkspace(page, 'brief', data)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 760 })
    for (const route of ['brief', 'feed', 'feed/very-long', 'attention', 'updates', 'history']) {
      await page.goto('/#/' + route)
      await expect(page.locator('main.view-' + route.split('/')[0])).toBeVisible()
      if (route === 'feed/very-long') await expect(page.getByRole('heading', { name: long })).toBeVisible()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      expect(overflow, route + ' at ' + width + 'px').toBeLessThanOrEqual(1)
    }
  }
})

test('At 320px preview timestamps remain readable and desktop actions align with the list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 750 })
  await openWorkspace(page, 'brief', sample(new Date(now)))
  const feed = page.getByRole('region', { name: 'From your feed' })
  await expect(feed.locator('time')).toHaveCount(3)
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const clipped = await feed.locator('time').evaluateAll((times) =>
    times.flatMap((time) => {
      const stamp = time.getBoundingClientRect()
      const caption = time.parentElement!.getBoundingClientRect()
      return stamp.right > caption.right + 1 || stamp.bottom > caption.bottom + 1 ? [time.textContent] : []
    }),
  )
  expect(clipped).toEqual([])
  await page.setViewportSize({ width: 1440, height: 950 })
  await feed.getByRole('button', { name: /view all/i }).click()
  const add = await page.getByRole('button', { name: 'Add entry' }).boundingBox()
  const firstRow = await page.getByRole('article').first().boundingBox()
  expect(add && firstRow).toBeTruthy()
  expect(Math.abs(add!.x + add!.width - (firstRow!.x + firstRow!.width))).toBeLessThan(2)
})

test('Feed, attention and history have no serious accessibility violations', async ({ page, baseURL }) => {
  test.setTimeout(60000)
  async function scan(selector: string) {
    const { violations } = await new AxeBuilder({ page }).include(selector).analyze()
    const serious = violations.filter((result) => result.impact === 'serious' || result.impact === 'critical')
    expect(
      serious.map((issue) => [issue.id, issue.nodes.map((node) => node.target)]),
      page.url(),
    ).toEqual([])
  }
  await page.context().setStorageState(sampleState(baseURL))
  for (const route of ['attention', 'history', 'updates', 'feed/critique', 'feed']) {
    await page.goto('/#/' + route)
    await expect(page.locator('main.view-' + route.split('/')[0] + ' h1')).toBeVisible()
    await scan('main')
  }
  await page.getByRole('button', { name: 'Customize' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await scan('dialog[open]')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Add entry' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await scan('dialog[open]')
})

async function commentTabs(page: Page) {
  const snapshot = empty()
  snapshot.posts = [
    entry('recovery', { read: true, comments: [{ id: 'first', created: now, text: 'Original comment' }] }),
  ]
  await openWorkspace(page, 'feed/recovery', snapshot)
  const other = await page.context().newPage()
  await openWorkspace(other, 'feed/recovery')
  return other
}

for (const deleted of [false, true])
  test(
    'a stale comment editor keeps its text after a remote ' + (deleted ? 'deletion' : 'edit'),
    async ({ page }) => {
      const other = await commentTabs(page)
      const row = page.locator('.feed-comment')
      const second = other.locator('.feed-comment')
      await row.getByRole('button', { name: 'Edit' }).click()
      const input = page.getByLabel('Edit comment')
      await input.fill('My draft')
      if (deleted) await second.getByRole('button', { name: 'Delete' }).click()
      else {
        await second.getByRole('button', { name: 'Edit' }).click()
        await other.getByLabel('Edit comment').fill('Their revision')
        await second.getByRole('button', { name: 'Save comment' }).click()
      }
      await expect(row.getByRole('alert')).toContainText(
        deleted ? 'This comment was deleted' : 'This comment changed',
      )
      await expect(input).toHaveValue('My draft')
      await expect(row.getByRole('button', { name: 'Save comment' })).toHaveCount(0)
      page.once('dialog', (prompt) => prompt.accept())
      await row.getByRole('button', { name: deleted ? 'Discard edits' : 'Load latest' }).click()
      if (deleted) await expect(row).toHaveCount(0)
      else await expect(input).toHaveValue('Their revision')
    },
  )

test('a pending post deletion cannot discard new comments from another tab', async ({ page }) => {
  const other = await commentTabs(page)
  await page.getByRole('main').getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('main').getByRole('button', { name: 'Delete entry' }).click()
  const dialog = page.getByRole('dialog')
  await other.getByLabel('Add a comment').fill('Another addition')
  await other.getByRole('main').getByRole('button', { name: 'Add comment' }).click()
  await expect(dialog.getByRole('alert')).toContainText('This post or its comments changed')
  await expect(dialog.getByRole('button', { name: 'Delete entry' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Review changes' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Another addition')).toBeVisible()
})

test('an overlap ending between clock ticks clears on the minute in both the brief and a fresh local reply', async ({
  page,
}) => {
  const data = empty()
  data.events = ['11:31', '11:55'].map((time, i) => ({
    id: 'studio' + i,
    title: 'Workshop ' + i,
    date: day,
    time,
    duration: 30,
    location: '',
    notes: '',
    color: 'blue',
  }))
  await page.clock.install({ time: new Date(now) })
  // Open the workspace with 12 seconds left in the overlap. A timer
  // relative to startup would leave stale results for another 18 seconds.
  await page.clock.pauseAt(new Date(day + 'T12:00:48Z'))
  await page.addInitScript(
    (workspace) => localStorage.setItem('headquarters.workspace.v1', JSON.stringify(workspace)),
    data,
  )
  await page.goto('/#/brief')
  const needs = page.getByRole('region', { name: 'Needs attention' })
  await expect(needs).toContainText('Workshop 0 / Workshop 1')
  await page.clock.runFor(12000)
  await expect(needs).toContainText('You’re caught up for today')
  await page.clock.resume()
  await page.goto('/#/chat')
  await page.getByRole('button', { name: 'What needs attention?', exact: true }).click()
  const reply = page.getByRole('log')
  await expect(reply).toContainText('Calendar checks cover ongoing and upcoming conflicts today.')
  await expect(reply).not.toContainText('Workshop 0')
})
