import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'

// Run the exact JavaScript for Automation worker with a synthetic Mail object
// and private input pipe. This exercises no Apple events or real accounts.
const header = readFileSync(new URL('../mac/mailSync.h', import.meta.url), 'utf8')
const source = header.split('hqMailWorkerSource =')[1].split('";\n')[0] + '"'
const worker = new Script(
  source
    .match(/"(?:[^"\\]|\\.)*"/g)!
    .map((line) => JSON.parse(line))
    .join('') + '\nrun()',
)

function row(n: number) {
  return {
    id: () => n,
    subject: () => 'Subject ' + n,
    sender: () => 'sender@example.invalid',
    content: () => 'Body ' + n,
    dateReceived: () => new Date(1700000000000 + n * 1000),
    readStatus: () => n % 2 === 0,
    get attachments(): never {
      throw new Error('Read attachments')
    },
  }
}
type Box = { name(): string; messages: ReturnType<typeof row>[]; mailboxes: Box[] }
function box(title: string, messages: number[], mailboxes: Box[] = []): Box {
  return { name: () => title, messages: messages.map(row), mailboxes }
}
function account(id: string, folders: Box[] = []) {
  return {
    id: () => id,
    name: () => 'My account',
    emailAddresses: () => [id + '@example.invalid'],
    mailboxes: Object.assign(folders, { name: () => folders.map((folder) => folder.name()) }),
  }
}
const identity = 'selected'
type Account = ReturnType<typeof account>
function request(
  accounts: Account[],
  payload: { list: true } | { account: string; cursor?: string } = { account: identity },
  running = true,
) {
  return JSON.parse(
    worker.runInNewContext(
      {
        Application: (name: string) => {
          assert.equal(name, 'com.apple.mail')
          return { running: () => running, accounts: () => accounts }
        },
        ObjC: { import: () => {}, unwrap: (input: string) => input },
        $: {
          NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: JSON.stringify(payload) } },
          NSString: { alloc: { initWithDataEncoding: (input: string) => input } },
        },
      },
      { timeout: 2500 },
    ),
  )
}
const ids = (result: { items: { identity: string }[] }) => result.items.map((item) => Number(item.identity))
const range = (first: number, count: number) => Array.from({ length: count }, (_, index) => first + index)

test('account discovery never reads a mailbox and a page only reads the account with a matching ID', () => {
  const other = account('other')
  let reads = 0
  Object.defineProperty(other, 'mailboxes', {
    get() {
      reads++
      throw new Error('other account')
    },
  })
  const selected = account(identity, [box('Inbox', [5])])
  assert.deepEqual(
    request([selected, other], { list: true }).accounts.map((a) => a.label),
    ['My account (selected@example.invalid)', 'My account (other@example.invalid)'],
  )
  assert.deepEqual(ids(request([other, selected])), [5])
  assert.deepEqual(request([other]), { error: 'unavailable' })
  assert.deepEqual(request([selected, selected]), { error: 'unavailable' })
  assert.equal(reads, 0)
})

test('closed Mail, denied automation, timeout and failure return fixed error codes only', () => {
  assert.deepEqual(request([], { list: true }, false), { error: 'mailClosed' })
  for (const [code, expected] of [
    [-1743, 'denied'],
    [-1744, 'denied'],
    [-10004, 'denied'],
    [-1712, 'timeout'],
    [-600, 'mailClosed'],
    [-1728, 'unavailable'],
  ]) {
    const selected = account(identity)
    selected.id = () => {
      throw { errorNumber: code, message: 'DO NOT RETURN' }
    }
    assert.deepEqual(request([selected]), { error: expected })
  }
})

test('all mail pages include deep folders with no total cap, newest first in each ordered mailbox', () => {
  const inbox = box('INBOX', range(1, 180))
  const archive = box('Archive', range(181, 125).reverse(), [
    box('2026', [], [box('四月', range(306, 87))]),
    box('Empty', []),
  ])
  const accounts = [account(identity, [archive, inbox, box('Sent', [393])])]
  let cursor = ''
  const all = []
  do {
    const page = request(accounts, { account: identity, cursor })
    assert.ok(!page.error)
    assert.ok(page.items.length <= 80 && page.next.length <= 256)
    assert.ok(!page.next.includes('Archive'))
    all.push(...page.items)
    cursor = page.next
  } while (cursor)
  assert.deepEqual(ids({ items: all }), [
    ...range(1, 180).reverse(),
    ...range(181, 125).reverse(),
    ...range(306, 87).reverse(),
    393,
  ])
  assert.equal(all[0].title, 'Subject 180')
  assert.equal(all[0].text, 'Body 180')
  assert.equal(all[0].at, 1700000180000)
  assert.equal(all[0].unread, false)
  assert.equal(all[1].unread, true)
  assert.equal(all[305].mailbox, 'Archive / 2026 / 四月')
  assert.deepEqual(request([account(identity)]), { items: [], next: '' })
})

test('Unicode body clipping, no attachment reads, and authored content is always plain text', () => {
  const folder = box('Inbox', [10])
  folder.messages[0].content = () => 'x'.repeat(19999) + '🪟'
  folder.messages[0].subject = () => '<script>throw new Error()</script>'
  const item = request([account(identity, [folder])]).items[0]
  assert.equal(item.text, 'x'.repeat(19999) + '…')
  assert.equal(item.title, '<script>throw new Error()</script>')
  assert.equal(item.from, 'sender@example.invalid')
})

test('new mail is delivered while paginating both Inbox and an older archive', () => {
  const inbox = box('Inbox', range(1, 100).reverse())
  const archive = box('Archive', range(101, 150).reverse())
  const accounts = [account(identity, [archive, inbox])]
  const first = request(accounts)
  inbox.messages.unshift(row(251))
  const second = request(accounts, { account: identity, cursor: first.next })
  assert.deepEqual(ids(second).slice(0, 3), [251, 20, 19])
  inbox.messages.unshift(row(252))
  const third = request(accounts, { account: identity, cursor: second.next })
  assert.equal(ids(third)[0], 252)
  const fourth = request(accounts, { account: identity, cursor: third.next })
  assert.equal(fourth.next, '')
  const all = [first, second, third, fourth].flatMap(ids)
  assert.deepEqual(
    all.sort((a, b) => a - b),
    range(1, 252),
  )
})

test('stale, malformed and cross-account cursors fail without a successful empty result', () => {
  const inbox = box('Inbox', range(1, 160))
  const keeper = account(identity, [inbox])
  const cursor = request([keeper]).next
  const other = account('other', [inbox])
  for (const value of ['1.bogus', '1.0.0.0.0.0.ffffff', '0'.repeat(400)]) {
    assert.deepEqual(request([keeper], { account: identity, cursor: value }), { error: 'staleCursor' })
  }
  assert.deepEqual(request([other], { account: 'other', cursor }), { error: 'staleCursor' })
  inbox.messages.splice(85, 1)
  assert.deepEqual(request([keeper], { account: identity, cursor }), { error: 'staleCursor' })
  let calls = 0
  keeper.id = () => (++calls === 1 ? identity : 'changed-account')
  assert.deepEqual(request([keeper]), { error: 'unavailable' })
})
