import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activitiesForView } from '../src/feed/model'
import { includesQuery } from '../src/workspace/logic'

test('local search recognizes canonically equivalent text in either direction', () => {
  for (const word of ['Café', 'cộng', 'Ångström', '계획', 'ガイド', 'हिन्दी', 'أهداف']) {
    const decomposed = word.normalize('NFD')
    assert.ok(includesQuery('  ' + decomposed.toUpperCase() + ' ', '', word), word)
    assert.ok(includesQuery(word, '📅 ' + decomposed), word)
  }
  // The lowercase form of Greek sigma changes at the end of a word.
  assert.ok(includesQuery('ΟΣ', 'ΚΟΣΜΟΣ'))
  assert.ok(includesQuery('κοσμοσ', 'κοσμος'))
})

test('local search keeps combining marks, script distinctions and literal queries', () => {
  for (const [needle, text] of [
    ['किला', 'कला'],
    ['ガイド', 'カイト'],
    ['café', 'cafe'],
    ['Ａ', 'A'],
    ['🙂', '🙃'],
    ['foo bar', 'foo   bar'],
  ])
    assert.equal(includesQuery(needle, text), false)
  assert.equal(includesQuery('  ', 'anything'), true)
  assert.equal(includesQuery('α β', 'α', 'β'), false)
  assert.equal(includesQuery('a.b', 'acb'), false)
})

test('history preserves Latin accent-insensitive matching and distinguishes voiced kana', () => {
  const changes = ['ガイド'.normalize('NFD'), 'カイト'].map((title, i) => ({
    id: String(i),
    title: 'Été ' + title,
    page: 'calendar' as const,
    created: '2026-12-14T12:00:00Z',
  }))
  assert.deepEqual(activitiesForView(changes, '', 'CALENDAR ete ガイド'), [changes[0]])
  assert.deepEqual(activitiesForView(changes, 'notes', 'ete'), [])
})
