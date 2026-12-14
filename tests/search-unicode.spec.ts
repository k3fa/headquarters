import { expect, test, type Page } from '@playwright/test'
import { empty, sample } from '../src/sample'
import type { Data } from '../src/types'

const key = 'headquarters.workspace.v1'
const now = '2026-12-14T12:00:00.000Z'
const templates = sample(new Date(now))

async function open(page: Page, route: string, data: Data) {
  await page.addInitScript(
    ({ key, value }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value)
    },
    { key, value: JSON.stringify(data) },
  )
  await page.goto('/#/' + route)
  await expect(page.getByRole('main')).toBeVisible()
}

test('Finder finds a decomposed title after thousands of tasks without changing the stored text', async ({
  page,
}) => {
  const data = empty()
  const title = 'Cafe\u0301 東京'
  data.tasks = Array.from({ length: 3000 }, (_, i) => ({
    ...templates.tasks[0],
    projectId: '',
    id: 't-' + i,
    title: i === 2999 ? title : '東京 ' + i,
  }))
  await open(page, 'settings', data)
  await page.keyboard.press('Control+k')
  const search = page.getByRole('combobox', { name: 'Search Headquarters' })
  await search.fill('東京 CAFÉ')
  await expect(page.getByRole('option')).toHaveCount(1)
  await search.press('Enter')
  await expect(page.getByRole('dialog').getByLabel('Title')).toHaveValue(title)
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toEqual(JSON.stringify(data))
})

test('Notes matches decomposed Hangul against composed body text and keeps the original note', async ({
  page,
}) => {
  const data = empty()
  const text = '오늘의 계획 🗓️'
  data.notes = [
    { id: 'kept', title: '테스트', text, updated: now },
    { id: 'other', title: '다른 메모', text: '어제의 계획', updated: now },
  ]
  await open(page, 'notes', data)
  await page.getByRole('searchbox', { name: 'Search notes' }).fill(text.normalize('NFD'))
  await expect(page.getByText('테스트', { exact: true })).toBeVisible()
  await expect(page.getByText('다른 메모', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: /테스트/ }).click()
  await expect(page.getByRole('dialog').locator('textarea')).toHaveValue(text)
})

test('Projects matches a decomposed voiced kana in a milestone without matching the unvoiced kana', async ({
  page,
}) => {
  const data = empty()
  data.projects = ['ガイド'.normalize('NFD'), 'カイト'].map((step, i) => ({
    ...templates.projects[0],
    id: 'p-' + i,
    title: 'Project ' + i,
    milestones: [{ id: 'm-' + i, title: step, done: false, date: '' }],
  }))
  await open(page, 'projects', data)
  await page.getByRole('searchbox', { name: 'Search projects' }).fill('ガイド')
  await expect(page.getByRole('button', { name: /^Project 0/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Project 1/ })).toHaveCount(0)
})

test('Feed keeps Hindi vowel signs distinct while matching unaccented Latin search terms', async ({
  page,
}) => {
  const data = empty()
  data.posts = ['किला', 'कला'].map((word, i) => ({
    ...templates.posts[0],
    id: 'post-' + i,
    title: word,
    body: 'Café',
    hidden: false,
  }))
  await open(page, 'feed', data)
  await page.getByRole('searchbox', { name: 'Search feed' }).fill('CAFE किला')
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('article')).toContainText('किला')
})

test('Chat history finds a combining sequence inside local messages without sending or editing it', async ({
  page,
}) => {
  const data = empty()
  const content = 'A\u030Angstro\u0308m 模型'
  data.chats = [{ id: 'local', title: 'Measurements', updated: now, messages: [{ role: 'user', content }] }]
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'POST') return
    // The companion checks availability on startup with an empty JSON object.
    if (req.url() === new URL('/api/headquarters/status', page.url()).href && req.postData() === '{}') return
    sent.push(req.url())
  })
  await open(page, 'chat', data)
  await page.getByRole('button', { name: 'Chat history', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search chats' }).fill('ångström')
  await expect(page.getByRole('button', { name: /^Measurements/ })).toBeVisible()
  expect(sent).toEqual([])
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toEqual(JSON.stringify(data))
})
