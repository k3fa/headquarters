import test from 'node:test'
import assert from 'node:assert/strict'
import { empty, sample } from '../src/sample'
import { inspectBackup, protectWorkspace } from '../src/backup'
import { parseBackupJson } from '../src/backupJson'
import {
  readBackup,
  readWorkspace,
  serializeWorkspace,
  workspaceLimit,
  WorkspaceLimitError,
} from '../src/validation'
import { readFile } from '../src/imports'

test('JSON names are compared within each object including escape sequences, never inside text', () => {
  const data = sample()
  data.notes[0].text = '{"notes":[],"notes":[{}]} \\" { } 🪻'
  const raw = JSON.stringify(data, null, 2)
  assert.deepEqual(parseBackupJson(raw), data)
  assert.deepEqual(parseBackupJson('[{"a":1}, {"a":2}, {"A":1,"a":2}]'), [{ a: 1 }, { a: 2 }, { A: 1, a: 2 }])
  for (const value of [
    '{"salt":"one", "salt":"two"}',
    '{"format":"x","format":"v"}',
    '{"items":[{"name":"x","n\\u0061me" : "y"}]}',
    '{"x\\"y":0,"x\\u0022y":1}',
    '{"😀":0,"\\ud83d\\ude00":1}',
  ]) {
    assert.throws(() => inspectBackup(value), /duplicate JSON keys/)
    assert.throws(() => readBackup(value), /duplicate JSON keys/)
  }
  for (const value of ['{', '{"name":', '{x:1}', '{"text":"abc\\'])
    assert.throws(() => inspectBackup(value), /read the JSON/)
})

test('a UTF-8 BOM and intentional replacement characters survive, malformed bytes do not', async () => {
  const data = empty()
  data.profile.name = '文\ufffd字'
  const backup = await readFile(new File(['\ufeff' + JSON.stringify(data)], 'test.JSON'))
  assert.deepEqual(backup, { kind: 'backup', data })
  await assert.rejects(
    readFile(new File(['{"name":"', new Uint8Array([0xc3, 0x28]), '"}'], 'test.JSON')),
    /UTF-8/,
  )
})

test('the size allowance for internal reset and restore markers cannot expand the backup limit', () => {
  const data = empty()
  data.notes = Array.from({ length: 40 }, (_, i) => ({
    id: 'n' + i,
    title: '月',
    text: i === 39 ? '' : '森'.repeat(100000),
    updated: '2026-01-01T00:00:00.000Z',
  }))
  data.notes[39].text = 'x'.repeat(workspaceLimit - JSON.stringify(data).length)
  for (const action of ['reset', 'restore']) {
    const generation = action + ':00000000-0000-0000-0000-000000000000'
    const raw = serializeWorkspace(data, generation)
    assert.equal(readWorkspace(raw).generation, generation)
    assert.equal(serializeWorkspace(readWorkspace(raw).data).length, workspaceLimit)
    assert.throws(() => readBackup(raw), /too large/)
    assert.throws(() => readWorkspace(raw + ' '), /too large/)
    assert.throws(() => readWorkspace(raw.replace(action, 'z'.repeat(action.length))), /too large/)
  }
  data.notes[39].text += '!'
  assert.throws(() => serializeWorkspace(data), WorkspaceLimitError)
})

test('plain and encrypted exports reject oversized collections, invalid rows and duplicate identifiers', async () => {
  const data = sample()
  data.goals[0].milestones = Array.from({ length: 10001 }, (_, i) => ({
    id: 'm' + i,
    title: 'check',
    date: '',
    done: false,
  }))
  assert.throws(() => serializeWorkspace(data), /10,000 milestones/)
  assert.throws(() => inspectBackup(JSON.stringify(data)), {
    message: 'This backup is too large for this workspace.',
  })
  await assert.rejects(protectWorkspace(data, 'synthetic phrase'), WorkspaceLimitError)
  data.goals[0].milestones = []
  data.notes.push({ ...data.notes[0] })
  assert.throws(() => serializeWorkspace(data), /notes/)
  data.notes.pop()
  data.events[0].date = '2026-02-31'
  assert.throws(() => serializeWorkspace(data), /events/)
})

test('workspace-only metadata and credential-shaped unknown fields do not enter plain backups', () => {
  const data = {
    ...empty(),
    workspaceGeneration: 'restore:00000000-0000-0000-0000-000000000000',
    access_token: 'synthetic',
  }
  assert.deepEqual(JSON.parse(serializeWorkspace(data)), empty())
})

test('invalid UTF-8 in a calendar or note fails before preview or refresh', async () => {
  for (const [name, message] of [
    ['walk.ics', 'UTF-8 calendar file'],
    ['notes.md', 'UTF-8 text file'],
  ]) {
    const file = new File(['日', new Uint8Array([0xff]), '記'], name)
    await assert.rejects(readFile(file), new RegExp(message))
  }
})
