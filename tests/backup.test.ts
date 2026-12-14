import assert from 'node:assert/strict'
import test from 'node:test'
import { pbkdf2Sync, createDecipheriv } from 'node:crypto'
import { empty, sample } from '../src/sample'
import { inspectBackup, phraseError, protectWorkspace, unlockWorkspace, unlockError } from '../src/backup'
import { readFile } from '../src/imports'

const phrase = '  plum orchard 🫐 pear 🍐  '
test('encrypted backups round-trip using independent Node and browser-compatible readers', async () => {
  const data = sample()
  data.notes[0].text = '今日の私の庭 🌳'.repeat(4800)
  const protected1 = await protectWorkspace(data, phrase)
  const protected2 = await protectWorkspace(data, phrase)
  const result = await readFile(new File([protected1], 'renamed.json'))
  assert.ok(result.kind === 'encrypted')
  assert.deepEqual(await unlockWorkspace(result, phrase), data)
  const example = JSON.parse(protected1)
  const other = JSON.parse(protected2)
  for (const key of ['salt', 'iv', 'ciphertext']) assert.notEqual(example[key], other[key])
  const key = pbkdf2Sync(Buffer.from(phrase), Buffer.from(example.salt, 'base64'), 600000, 32, 'sha256')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(example.iv, 'base64'))
  const body = Buffer.from(example.ciphertext, 'base64')
  decipher.setAAD(Buffer.from('Headquarters encrypted backup v1'))
  decipher.setAuthTag(body.subarray(-16))
  assert.deepEqual(
    JSON.parse(Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()]).toString()),
    data,
  )
})
test('authentication rejects a wrong secret or tampered salt, nonce, payload or tag', async () => {
  const file = inspectBackup(await protectWorkspace(empty(), phrase))
  assert.ok(file.kind === 'encrypted')
  await assert.rejects(unlockWorkspace(file, phrase.trim()), { message: unlockError })
  for (const field of ['salt', 'iv', 'ciphertext', 'tag'] as const) {
    const copy = structuredClone(file)
    if (field === 'tag') copy.ciphertext[copy.ciphertext.length - 1] ^= 1
    else copy[field][0] ^= 1
    await assert.rejects(unlockWorkspace(copy, phrase), { message: unlockError })
  }
})
test('backups reject unexpected formats, oversize parameters and short passphrases', async () => {
  const old = empty()
  assert.deepEqual(inspectBackup(JSON.stringify(old)), { kind: 'backup', data: old })
  const parsed = JSON.parse(await protectWorkspace(old, phrase))
  for (const fields of [
    { format: 'unknown' },
    { iterations: 1 },
    { ciphertext: '%%%' },
    { salt: '' },
    { iv: 'AA==' },
  ]) {
    assert.throws(() => inspectBackup(JSON.stringify({ ...parsed, ...fields })))
  }
  assert.ok(phraseError('💡'.repeat(11) + '        '))
  assert.ok(phraseError('y'.repeat(1025)))
  assert.equal(phraseError('💡'.repeat(12)), '')
  await assert.rejects(protectWorkspace(old, '            '))
})
