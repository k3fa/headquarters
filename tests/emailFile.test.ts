import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emailFile } from '../src/emailFile'

const read = (raw: string) => emailFile(new TextEncoder().encode(raw).buffer)
const alternative = (parts: string[]) =>
  'Content-Type: multipart/alternative; boundary=alt\n\n' +
  parts.map((part) => '--alt\n' + part + '\n').join('') +
  '--alt--'

test('UTF-8 mail keeps only the requested fields and normalizes CRLF', () => {
  assert.deepEqual(
    read(
      [
        '\ufeffMessage-Id: <one@example.invalid>',
        'From: Frédéric <sender@example.invalid>',
        'Bcc: private@example.invalid',
        'Date: Mon, 14 Dec 2026 10:00:00 -0700',
        'sUbJeCt: 明日の予定',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'Bonjour 🌻',
        '第二行',
        '',
      ].join('\r\n'),
    ),
    {
      id: 'one@example.invalid',
      subject: '明日の予定',
      from: 'Frédéric <sender@example.invalid>',
      received: 'Mon, 14 Dec 2026 10:00:00 -0700',
      text: 'Bonjour 🌻\n第二行',
    },
  )
  assert.deepEqual(read('From: sender@example.invalid\n\nTest'), {
    id: '',
    subject: '',
    from: 'sender@example.invalid',
    received: '',
    text: 'Test',
  })
})

test('folded encoded headers and quoted-printable body decode independently', () => {
  const result = read(
    [
      'Subject: =?UTF-8?Q?Caf=C3=A9_?=',
      ' =?UTF-8?B?' + Buffer.from('お茶').toString('base64') + '?=',
      'From: =?iso-8859-1?Q?Andr=E9?= <sender@example.invalid>',
      'Content-Type: text/plain;',
      '\tcharset="iso-8859-1"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'R=E9union =E0 9=',
      'h=20demain.',
    ].join('\r\n'),
  )
  assert.equal(result.subject, 'Café お茶')
  assert.equal(result.from, 'André <sender@example.invalid>')
  assert.equal(result.text, 'Réunion à 9h demain.')
})

test('nested multipart mail prefers plain text and ignores preamble, files and other messages', () => {
  const mime = [
    'Subject: Meeting',
    'Content-Type: multipart/mixed; boundary="a.b+0"',
    '',
    'Preamble',
    '--a.b+0',
    'Content-Type: text/plain',
    'Content-Disposition: attachment',
    '',
    'Secret attachment',
    '--a.b+0',
    "Content-Type: text/plain; name*=utf-8''notes.txt",
    '',
    'Named file',
    '--a.b+0',
    'Content-Type: message/rfc822',
    '',
    'From: another@example.invalid',
    '',
    'Nested message',
    '--a.b+0',
    alternative([
      'Content-Type: text/html\n\n<p>HTML version</p>',
      'Content-Type: text/plain\nContent-Transfer-Encoding: base64\n\n' +
        Buffer.from('Plain text 🎉')
          .toString('base64')
          .replace(/(.{8})/g, '$1\n'),
    ]),
    '--a.b+0--',
    'Epilogue',
  ]
    .join('\n')
    .replace(/\n/g, '\r\n')
  assert.equal(read(mime).text, 'Plain text 🎉')
})

test('MIME delimiters are whole lines and do not swallow similarly prefixed text', () => {
  const part = 'Content-Type: text/plain\n\nEvent\n--alternate\n--alt-extra\nLast line'
  assert.equal(
    read('Subject: Test\n' + alternative([part])).text,
    'Event\n--alternate\n--alt-extra\nLast line',
  )
})

test('HTML mail produces plain text without active content, remote image URLs or hidden metadata', () => {
  const html = [
    'Subject: Reminder\nContent-Type: text/html; charset=UTF-8\n\n',
    '<!DOCTYPE html><html><HEAD><title>Not body</title><style>x {}</style></HEAD>',
    '<body><!--hidden--><script>window.open("https://hidden.invalid")</script>',
    '<img src="https://pixel.invalid" onerror="bad()">',
    '<p title="x > y">Fish &amp; <b>chips</b>&nbsp;&#x1f642;</p>',
    '<div><a href="https://link.invalid">Today</a><br>1 &lt; 3</div>',
    '<iframe src="https://other.invalid">ignored</iframe></body></html>',
  ].join('')
  assert.equal(read(html).text, 'Fish & chips 🙂\nToday\n1 < 3')
})

test('unreadable content is rejected without including mail details in errors', () => {
  const subject = 'Subject: Private\n'
  for (const input of [
    'random text',
    'X-Unrelated: header\n\nbody',
    subject + 'Content-Type: multipart/encrypted\n\nbody',
    subject + 'Content-Type: text/plain\nContent-Disposition: attachment; filename=m.txt\n\nsecret',
    subject + 'Content-Type: text/plain; charset=private-charset\n\nsecret',
    subject + 'Content-Transfer-Encoding: base64\n\n%%secret',
    subject + 'Content-Type: text/html\n\n<style>secret</style><img src="ignore">',
    subject + 'Content-Type: multipart/alternative; boundary=alt\n\n--alt\n\nsecret',
    subject + 'Content-Type: text/plain\nContent-Type: text/html\n\nsecret',
    subject + '\nBinary\x00content',
    subject + '\n',
  ]) {
    assert.throws(() => read(input), {
      message: 'This message couldn’t be read. Paste the text into a new note instead.',
    })
  }
})

test('file, body, header, MIME depth and part budgets stop oversized imports', () => {
  assert.throws(() => emailFile(new ArrayBuffer(4_000_001)), /4 MB/)
  assert.throws(() => read('Subject: Test\n\n' + 'a'.repeat(80_001)), /80,000/)
  assert.equal(read('Subject: Test\n\n' + 'a'.repeat(80_000)).text.length, 80_000)
  assert.throws(() => read('Subject: ' + 'a'.repeat(100_000) + '\n\nText'), /couldn’t be read/)
  assert.throws(
    () => read('Subject: Test\n' + alternative(Array(101).fill('Content-Type: text/plain\n\nx'))),
    /couldn’t be read/,
  )
  let nested = 'Content-Type: text/plain\n\nOK'
  for (let i = 0; i < 9; i++)
    nested =
      'Content-Type: multipart/mixed; boundary=b' + i + '\n\n--b' + i + '\n' + nested + '\n--b' + i + '--'
  assert.throws(() => read('Subject: Test\n' + nested), /couldn’t be read/)
})

test('header limits preserve Unicode and prevent line breaks from decoded headers', () => {
  assert.equal(read('Subject: \tDéjà\t \n\nBody').subject, 'Déjà')
  assert.equal(read('Subject: 😠\n\nBody').subject, '😠')
  const subject = '🌻'.repeat(130)
  const result = read(
    [
      'Message-ID: <' + 'm'.repeat(1025) + '>',
      'From: =?UTF-8?Q?Sender=0D=0AInjected?=',
      'Subject: X' + subject,
      'Date: ' + 'd'.repeat(150),
      '',
      'OK',
    ].join('\n'),
  )
  assert.equal(result.id.length, 1024)
  assert.equal(result.subject, 'X' + '🌻'.repeat(119))
  assert.equal(result.from, 'Sender  Injected')
  assert.equal(result.received.length, 128)
})
