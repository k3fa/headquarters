import { expect, test, type Page } from '@playwright/test'
import { empty } from '../src/sample'
import type { Data } from '../src/types'

const storageKey = 'headquarters.workspace.v1'
const day = '2026-03-09'
const created = day + 'T08:00:00.000Z'
const paths = { task: 'plan', event: 'calendar/schedule%2F' + day, post: 'feed/post1' }
type Kind = keyof typeof paths

function fixture(): Data {
  const data = empty()
  data.tasks.push({
    id: 'task1',
    title: 'Initial task',
    date: day,
    time: '14:00',
    priority: true,
    projectId: 'project1',
    status: 'Next',
    notes: 'Original notes',
    url: '',
  })
  data.projects.push({
    id: 'project1',
    title: 'Example project',
    color: 'green',
    description: '',
    nextAction: '',
    url: '',
    milestones: [{ id: 'step1', title: 'Check draft', date: day, done: false, taskId: 'task1' }],
  })
  data.events.push({
    id: 'event1',
    uid: 'synthetic|2026-03-09T09:00:00',
    title: 'Initial event',
    date: day,
    time: '09:00',
    duration: 45,
    location: 'Meeting room',
    color: 'blue',
    notes: 'Original agenda',
  })
  data.posts.push({
    id: 'post1',
    title: 'Initial post',
    body: 'Original body',
    source: 'Notebook',
    category: 'Interests',
    url: '',
    created,
    saved: true,
    read: true,
    hidden: false,
    comments: [{ id: 'comment1', text: 'Original comment', created }],
  })
  return data
}

const editor = (page: Page) => page.getByRole('dialog')
const action = (page: Page, name: string) => editor(page).getByRole('button', { name, exact: true })
const field = (page: Page, name: string) => editor(page).getByRole('textbox', { name, exact: true })
const saved = (page: Page): Promise<Data> =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), storageKey)

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort(),
  )
  await page.addInitScript(
    ({ key, data }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data))
    },
    { key: storageKey, data: fixture() },
  )
})

async function openEditor(page: Page, kind: Kind) {
  await page.goto('/#/' + paths[kind])
  const main = page.getByRole('main')
  if (kind === 'post') {
    await main.getByRole('button', { name: 'More actions' }).click()
    await main.getByRole('button', { name: 'Edit entry' }).click()
  } else {
    await main.getByText('Initial ' + kind, { exact: true }).click()
  }
  await expect(field(page, 'Title')).toHaveValue('Initial ' + kind)
}

async function twoEditors(page: Page, kind: Kind, second = kind) {
  await openEditor(page, kind)
  const other = await page.context().newPage()
  await openEditor(other, second)
  return other
}

async function expectStale(page: Page, draftTitle: string) {
  await expect(action(page, 'Save as new')).toBeVisible()
  await expect(editor(page).getByRole('alert')).toBeVisible()
  await expect(field(page, 'Title')).toHaveValue(draftTitle)
  await expect(
    editor(page).getByRole('button', { name: /^(Save|Save changes|Delete|Copy text)$/ }),
  ).toHaveCount(0)
}

async function saveCopy(page: Page) {
  await action(page, 'Save as new').click()
  await expect(editor(page)).toHaveCount(0)
  await expect(page.getByText('Saved as a new item.', { exact: true })).toBeVisible()
}

test('Offline task edits in two tabs preserve the latest task, its links and a separate draft copy', async ({
  page,
  context,
}) => {
  const other = await twoEditors(page, 'task')
  await context.setOffline(true)
  await field(page, 'Title').fill('Unsaved task')
  await field(page, 'Notes').fill('Keep my draft')
  await field(other, 'Title').fill('Latest task')
  await action(other, 'Save').click()
  await expectStale(page, 'Unsaved task')
  await expect(field(page, 'Notes')).toHaveValue('Keep my draft')
  await saveCopy(page)
  const data = await saved(page)
  expect(data.tasks).toHaveLength(2)
  expect(data.tasks.find((task) => task.id === 'task1')).toMatchObject({
    title: 'Latest task',
    notes: 'Original notes',
  })
  expect(data.tasks.find((task) => task.id !== 'task1')).toMatchObject({
    title: 'Unsaved task',
    notes: 'Keep my draft',
    projectId: 'project1',
  })
  expect(data.projects[0].milestones[0].taskId).toBe('task1')
})

test('A deleted imported event can be copied without its UID after declining to discard the draft', async ({
  page,
}) => {
  const other = await twoEditors(page, 'event')
  await field(page, 'Title').fill('Draft event')
  await field(page, 'Location').fill('Another room')
  await action(other, 'Delete').click()
  await expectStale(page, 'Draft event')
  page.once('dialog', (prompt) => prompt.dismiss())
  await page.keyboard.press('Escape')
  await expect(field(page, 'Location')).toHaveValue('Another room')
  await editor(page).getByLabel('End time').fill('08:30')
  await action(page, 'Save as new').click()
  await expect(editor(page)).toContainText('end after it starts')
  expect((await saved(page)).events).toHaveLength(0)
  await editor(page).getByLabel('End time').fill('09:45')
  await saveCopy(page)
  const { events } = await saved(page)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ title: 'Draft event', location: 'Another room', duration: 45 })
  expect(events[0].id).not.toBe('event1')
  expect(events[0]).not.toHaveProperty('uid')
})

test('Load latest replaces the stale feed draft and allows a normal edit of the new version', async ({
  page,
}) => {
  const other = await twoEditors(page, 'post')
  await field(page, 'Title').fill('Draft post')
  await field(page, 'Text').fill('Unpublished text')
  await field(other, 'Title').fill('Latest post')
  await field(other, 'Text').fill('Latest text')
  await editor(other).getByLabel('Category').selectOption('Personal')
  await action(other, 'Save changes').click()
  await expectStale(page, 'Draft post')
  await expect(field(page, 'Text')).toHaveValue('Unpublished text')
  await expect(editor(page).getByLabel('Category')).toHaveValue('Interests')
  page.once('dialog', (prompt) => prompt.accept())
  await action(page, 'Load latest').click()
  await expect(field(page, 'Title')).toHaveValue('Latest post')
  await expect(field(page, 'Text')).toHaveValue('Latest text')
  await expect(editor(page).getByLabel('Category')).toHaveValue('Personal')
  await field(page, 'Title').fill('Reviewed')
  await action(page, 'Save changes').click()
  const { posts } = await saved(page)
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({ id: 'post1', title: 'Reviewed', body: 'Latest text', saved: true })
  expect(posts[0].comments).toHaveLength(1)
})

test('A post deleted in another tab leaves the draft available as a fresh entry', async ({ page }) => {
  await openEditor(page, 'post')
  await field(page, 'Title').fill('Revised post')
  const other = await page.context().newPage()
  await other.goto('/#/' + paths.post)
  await other.getByRole('button', { name: 'More actions' }).click()
  await other.getByRole('button', { name: 'Delete entry' }).click()
  await action(other, 'Delete entry').click()
  await expectStale(page, 'Revised post')
  await expect(field(page, 'Text')).toHaveValue('Original body')
  await saveCopy(page)
  const { posts } = await saved(page)
  expect(posts).toHaveLength(1)
  expect(posts[0].id).not.toBe('post1')
  expect(posts[0]).toMatchObject({
    title: 'Revised post',
    body: 'Original body',
    category: 'Interests',
    source: 'Notebook',
    saved: false,
    comments: [],
  })
})

test('A different record changing does not block an ordinary save', async ({ page }) => {
  const other = await twoEditors(page, 'task', 'event')
  await field(page, 'Title').fill('Unrelated draft')
  await field(other, 'Title').fill('Edited event')
  await action(other, 'Save').click()
  await expect(page.getByText('Workspace updated in another tab')).toBeAttached()
  await action(page, 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  const data = await saved(page)
  expect(data.events[0].title).toBe('Edited event')
  expect(data.tasks).toHaveLength(1)
  expect(data.tasks[0]).toMatchObject({ id: 'task1', title: 'Unrelated draft' })
})

for (const [kind, label] of [
  ['task', 'Delete'],
  ['event', 'Save'],
  ['post', 'Save changes'],
] as const) {
  test(
    kind + ' rechecks storage before ' + label + ' even without a storage notification',
    async ({ page }) => {
      await openEditor(page, kind)
      await field(page, 'Title').fill('Work in progress')
      // A write from this same isolated document produces no storage event.
      // Trigger the action immediately, before any focus or polling refresh.
      await action(page, label).evaluate(
        (button, { key, kind }) => {
          const data: Data = JSON.parse(localStorage.getItem(key)!)
          const record = kind === 'task' ? data.tasks[0] : kind === 'event' ? data.events[0] : data.posts[0]
          record.title = 'Changed outside the editor'
          localStorage.setItem(key, JSON.stringify(data))
          if (button instanceof HTMLButtonElement) button.click()
        },
        { key: storageKey, kind },
      )
      await expectStale(page, 'Work in progress')
      const data = await saved(page)
      const records = kind === 'task' ? data.tasks : kind === 'event' ? data.events : data.posts
      expect(records.map((item) => item.title)).toEqual(['Changed outside the editor'])
    },
  )
}
