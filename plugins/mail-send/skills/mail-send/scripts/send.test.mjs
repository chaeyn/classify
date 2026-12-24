import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { appendAudit, auditLine, defaultAuditPath } from './audit.mjs'
import { fingerprint, formatPreview, normalizeDraft, parseDraftJson, splitAddresses } from './draft.mjs'
import {
  ATTACHMENT_LIMIT,
  buildSendArgs,
  extractMessageId,
  listAccounts,
  runGwscli,
  sendDraft,
  signedInAccount,
} from './gwscli-send.mjs'
import { main, parseArgs, runSend } from './send.mjs'

const PDF = join(mkdtempSync(join(tmpdir(), 'classify-mail-send-')), 'notes.pdf')
writeFileSync(PDF, 'pdf bytes')

const SAMPLE = {
  account: 'sender@example.com',
  to: ['alice@example.com', 'bob@example.com'],
  cc: ['cc@example.com'],
  bcc: [],
  subject: 'Weekly notes',
  body: 'Hello Alice and Bob,\n\nHere are the notes.\n',
  attachments: [PDF],
}

function fakeGwscli(script) {
  const dir = mkdtempSync(join(tmpdir(), 'classify-fake-gwscli-'))
  const bin = join(dir, 'gwscli')
  writeFileSync(bin, `#!/usr/bin/env node\n${script}\n`)
  chmodSync(bin, 0o755)
  return bin
}

async function withBin(bin, run) {
  const saved = process.env.CLASSIFY_GWSCLI_BIN
  process.env.CLASSIFY_GWSCLI_BIN = bin
  try {
    return await run()
  } finally {
    if (saved === undefined) delete process.env.CLASSIFY_GWSCLI_BIN
    else process.env.CLASSIFY_GWSCLI_BIN = saved
  }
}

test('gwscli runs with stdin closed and fails at once when it asks for an answer', async () => {
  const bin = fakeGwscli(`
const fs = require('node:fs')
let input = 'open'
try { input = fs.fstatSync(0).isFIFO() ? 'pipe' : 'other'; } catch { input = 'closed' }
fs.writeFileSync(process.env.FAKE_GWSCLI_LOG, input)
process.stdout.write('This message is from an external sender. Allow the agent to read it? [ALLOW_ONCE/DENY]: ')
setTimeout(() => process.exit(0), 60000)
`)
  const log = join(mkdtempSync(join(tmpdir(), 'classify-fake-log-')), 'stdin.txt')
  process.env.FAKE_GWSCLI_LOG = log
  const started = Date.now()
  await withBin(bin, () =>
    assert.rejects(runGwscli(['gmail', 'send_message'], { timeout: 30_000 }), (error) => {
      assert.match(error.message, /gwscli gmail send_message asked for an answer/)
      assert.match(error.message, /nobody can answer/)
      return true
    }),
  )
  assert.ok(Date.now() - started < 10_000)
  assert.notEqual(readFileSync(log, 'utf8'), 'pipe')
  delete process.env.FAKE_GWSCLI_LOG
})

test('the account check reads gwscli people get_user_profile and fails closed without one email', async () => {
  const good = fakeGwscli(`
if (process.argv[2] === 'people' && process.argv[3] === 'get_user_profile') {
  console.log(JSON.stringify({ name: 'Test Person', email: 'Sender@Example.com' }))
} else { process.exit(3) }
`)
  assert.equal(await withBin(good, () => signedInAccount()), 'sender@example.com')
  const none = fakeGwscli(`console.log(JSON.stringify({ name: 'Test Person' }))`)
  await withBin(none, () => assert.rejects(signedInAccount(), /cannot confirm the account/))
  const failing = fakeGwscli(`console.error('insufficient scopes'); process.exit(1)`)
  await withBin(failing, () => assert.rejects(signedInAccount(), /cannot confirm the account.*insufficient scopes/))
  await withBin(none, () =>
    assert.rejects(sendDraft(normalizeDraft(SAMPLE), { read: () => Buffer.from('pdf bytes') }), /cannot confirm the account/),
  )
})

test('splitAddresses accepts strings and arrays', () => {
  assert.deepEqual(splitAddresses('a@example.com, b@example.com;c@example.com'), [
    'a@example.com',
    'b@example.com',
    'c@example.com',
  ])
  assert.deepEqual(splitAddresses(['a@example.com', '']), ['a@example.com'])
  assert.deepEqual(splitAddresses(undefined), [])
})

test('normalizeDraft fixes shape and rejects bad input', () => {
  const draft = normalizeDraft({
    account: ' sender@example.com ',
    to: 'alice@example.com, bob@example.com',
    subject: ' Hi ',
    body: '',
    cc: 'cc@example.com',
    attachments: '/tmp/a.pdf',
  })
  assert.deepEqual(draft, {
    account: 'sender@example.com',
    to: ['alice@example.com', 'bob@example.com'],
    cc: ['cc@example.com'],
    bcc: [],
    subject: 'Hi',
    body: '',
    attachments: ['/tmp/a.pdf'],
  })
  assert.throws(() => normalizeDraft({ account: 'x', to: ['a@example.com'], subject: 's', body: '' }), /email/)
  assert.throws(() => normalizeDraft({ account: 'a@example.com', to: [], subject: 's', body: '' }), /to/)
  assert.throws(() => normalizeDraft({ account: 'a@example.com', to: ['a@example.com'], subject: '', body: '' }), /subject/)
})

test('fingerprint changes when any draft field changes', () => {
  const base = fingerprint(normalizeDraft(SAMPLE))
  assert.equal(fingerprint(normalizeDraft(SAMPLE)), base)
  assert.notEqual(
    fingerprint(normalizeDraft({ ...SAMPLE, subject: 'Weekly notes!' })),
    base,
  )
  assert.notEqual(
    fingerprint(normalizeDraft({ ...SAMPLE, body: `${SAMPLE.body} ` })),
    base,
  )
  assert.notEqual(
    fingerprint(normalizeDraft({ ...SAMPLE, to: ['bob@example.com', 'alice@example.com'] })),
    base,
  )
})

test('formatPreview shows account, recipients, subject, body, fingerprint', () => {
  const draft = normalizeDraft(SAMPLE)
  const text = formatPreview(draft, 'abc')
  assert.match(text, /From: sender@example.com/)
  assert.match(text, /To: alice@example.com, bob@example.com/)
  assert.match(text, /Cc: cc@example.com/)
  assert.match(text, /Subject: Weekly notes/)
  assert.match(text, /Attachments: .*notes\.pdf/)
  assert.match(text, /Fingerprint: abc/)
  assert.match(text, /Here are the notes/)
})

test('buildSendArgs sends JSON lists and base64 attachments to gwscli send_message', () => {
  const args = buildSendArgs(normalizeDraft(SAMPLE), () => Buffer.from('pdf bytes'))
  assert.deepEqual(args.slice(0, 6), [
    'gmail',
    'send_message',
    '--to=["alice@example.com","bob@example.com"]',
    '--subject=Weekly notes',
    '--body=Hello Alice and Bob,\n\nHere are the notes.\n',
    '--cc=["cc@example.com"]',
  ])
  assert.equal(args.some((arg) => arg.startsWith('--bcc=')), false)
  assert.equal(
    args.at(-1),
    `--attachments=${JSON.stringify([{ filename: 'notes.pdf', content: Buffer.from('pdf bytes').toString('base64') }])}`,
  )
  assert.throws(
    () => buildSendArgs(normalizeDraft(SAMPLE), () => Buffer.alloc(ATTACHMENT_LIMIT + 1)),
    /Drive link/,
  )
})

test('sendDraft refuses a draft from another account and sends the approved draft without an answer', async () => {
  const calls = []
  const run = async (args, options) => {
    calls.push({ args, options })
    if (args[0] === 'people') return { stdout: '{"name":"Test Person","email":"Sender@Example.com"}' }
    return { stdout: '{"id":"msg-2"}' }
  }
  const read = () => Buffer.from('pdf bytes')
  const sent = await sendDraft(normalizeDraft(SAMPLE), { run, read })
  assert.equal(sent.messageId, 'msg-2')
  assert.deepEqual(calls[0].args, ['people', 'get_user_profile'])
  assert.deepEqual(calls[1].options, {})
  assert.deepEqual(await listAccounts({ run }), ['sender@example.com'])
  calls.length = 0
  await assert.rejects(
    sendDraft(normalizeDraft({ ...SAMPLE, account: 'other@example.com' }), { run, read }),
    /signed in as sender@example.com, not other@example.com/,
  )
  assert.equal(calls.some((call) => call.args[1] === 'send_message'), false)
})

test('sendDraft uses the injected mock and never calls gwscli', async () => {
  const seen = []
  const result = await sendDraft(normalizeDraft(SAMPLE), {
    send: async (args) => {
      seen.push(args)
      return { stdout: '{"id":"msg-1"}', messageId: 'msg-1' }
    },
  })
  assert.equal(result.messageId, 'msg-1')
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].slice(0, 2), ['gmail', 'send_message'])
})

test('extractMessageId reads JSON and plain forms', () => {
  assert.equal(extractMessageId('{"id":"abc"}'), 'abc')
  assert.equal(extractMessageId('message id: xyz'), 'xyz')
  assert.equal(extractMessageId(''), null)
})

test('audit lines omit the body and append to a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-mail-send-'))
  const path = join(dir, 'nested', 'audit.jsonl')
  const line = auditLine({
    at: '2026-11-17T00:00:00.000Z',
    account: 'sender@example.com',
    to: ['alice@example.com'],
    subject: 'Hi',
    fingerprint: 'fp',
    ok: true,
    messageId: 'm1',
  })
  assert.equal(line.includes('body'), false)
  appendAudit(path, {
    at: '2026-11-17T00:00:00.000Z',
    account: 'sender@example.com',
    to: ['alice@example.com'],
    subject: 'Hi',
    fingerprint: 'fp',
    ok: true,
    messageId: 'm1',
  })
  assert.equal(readFileSync(path, 'utf8'), line)
  assert.match(defaultAuditPath(), /mail-send-audit\.jsonl$/)
})

test('audit path env prefers classify and accepts legacy maru', () => {
  const prevNew = process.env.CLASSIFY_MAIL_SEND_AUDIT
  const prevOld = process.env.MARU_MAIL_SEND_AUDIT
  process.env.CLASSIFY_MAIL_SEND_AUDIT = '/new/audit.jsonl'
  process.env.MARU_MAIL_SEND_AUDIT = '/old/audit.jsonl'
  try {
    assert.equal(defaultAuditPath(), '/new/audit.jsonl')
    delete process.env.CLASSIFY_MAIL_SEND_AUDIT
    assert.equal(defaultAuditPath(), '/old/audit.jsonl')
  } finally {
    if (prevNew === undefined) delete process.env.CLASSIFY_MAIL_SEND_AUDIT
    else process.env.CLASSIFY_MAIL_SEND_AUDIT = prevNew
    if (prevOld === undefined) delete process.env.MARU_MAIL_SEND_AUDIT
    else process.env.MARU_MAIL_SEND_AUDIT = prevOld
  }
})

test('parseArgs requires --draft-json for send/preview', () => {
  assert.deepEqual(parseArgs(['--accounts']), { mode: 'accounts' })
  assert.throws(() => parseArgs([]), /draft-json/)
  const json = JSON.stringify(SAMPLE)
  assert.deepEqual(parseArgs(['--draft-json', json]), { mode: 'send', draftJson: json })
  assert.deepEqual(parseArgs(['--preview', '--draft-json', json]), {
    mode: 'preview',
    draftJson: json,
  })
})

test('runSend preview does not call the sender', async () => {
  let called = false
  const result = await runSend({
    mode: 'preview',
    draftJson: JSON.stringify(SAMPLE),
    send: async () => {
      called = true
      return { stdout: '' }
    },
  })
  assert.equal(called, false)
  assert.equal(result.sent, false)
  assert.equal(result.ok, true)
  assert.match(result.preview, /Weekly notes/)
})

test('runSend sends through the mock, logs success, and refuses real send under MOCK', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-mail-send-'))
  const auditPath = join(dir, 'audit.jsonl')
  const calls = []

  const ok = await runSend({
    mode: 'send',
    draftJson: JSON.stringify(SAMPLE),
    auditPath,
    send: async (args) => {
      calls.push(args)
      return { stdout: '{"id":"msg-42"}', messageId: 'msg-42' }
    },
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.sent, true)
  assert.equal(ok.messageId, 'msg-42')
  assert.equal(calls.length, 1)
  const logged = JSON.parse(readFileSync(auditPath, 'utf8'))
  assert.equal(logged.ok, true)
  assert.equal(logged.account, 'sender@example.com')
  assert.deepEqual(logged.to, ['alice@example.com', 'bob@example.com'])
  assert.equal(logged.subject, 'Weekly notes')
  assert.equal(logged.messageId, 'msg-42')
  assert.equal('body' in logged, false)

  const prev = process.env.CLASSIFY_MAIL_SEND_MOCK
  process.env.CLASSIFY_MAIL_SEND_MOCK = '1'
  try {
    await assert.rejects(
      () => runSend({ mode: 'send', draftJson: JSON.stringify(SAMPLE), auditPath }),
      /CLASSIFY_MAIL_SEND_MOCK/,
    )
  } finally {
    if (prev === undefined) delete process.env.CLASSIFY_MAIL_SEND_MOCK
    else process.env.CLASSIFY_MAIL_SEND_MOCK = prev
  }
})

test('runSend records the exact error when the mock sender fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-mail-send-'))
  const auditPath = join(dir, 'audit.jsonl')
  const result = await runSend({
    mode: 'send',
    draftJson: JSON.stringify(SAMPLE),
    auditPath,
    send: async () => {
      throw new Error('gwscli gmail send_message failed: quota exceeded')
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.sent, false)
  assert.match(result.error, /quota exceeded/)
  const logged = JSON.parse(readFileSync(auditPath, 'utf8'))
  assert.equal(logged.ok, false)
  assert.match(logged.error, /quota exceeded/)
})

test('main --preview and mocked --accounts / send exit codes', async () => {
  const lines = []
  const errors = []
  const json = JSON.stringify(SAMPLE)

  const previewCode = await main(['--preview', '--draft-json', json], {
    log: (text) => lines.push(text),
    error: (text) => errors.push(text),
  })
  assert.equal(previewCode, 0)
  assert.ok(lines.some((line) => line.includes('Weekly notes')))

  const accountCode = await main(['--accounts'], {
    listAccounts: async () => ['one@example.com', 'two@example.com'],
    log: (text) => lines.push(text),
    error: (text) => errors.push(text),
  })
  assert.equal(accountCode, 0)
  assert.ok(lines.some((line) => line.includes('one@example.com')))

  const dir = mkdtempSync(join(tmpdir(), 'classify-mail-send-'))
  const sendCode = await main(['--draft-json', json], {
    auditPath: join(dir, 'a.jsonl'),
    send: async () => ({ stdout: '{"id":"m"}', messageId: 'm' }),
    log: (text) => lines.push(text),
    error: (text) => errors.push(text),
  })
  assert.equal(sendCode, 0)

  const failCode = await main(['--draft-json', json], {
    auditPath: join(dir, 'b.jsonl'),
    send: async () => {
      throw new Error('boom')
    },
    log: (text) => lines.push(text),
    error: (text) => errors.push(text),
  })
  assert.equal(failCode, 1)
  assert.ok(errors.some((line) => line.includes('boom')))
})

test('parseDraftJson reads a file-shaped payload', () => {
  const dir = mkdtempSync(join(tmpdir(), 'classify-mail-send-'))
  const file = join(dir, 'draft.json')
  writeFileSync(file, JSON.stringify(SAMPLE))
  const draft = parseDraftJson(readFileSync(file, 'utf8'))
  assert.equal(draft.account, 'sender@example.com')
})
