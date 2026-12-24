#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { appendAudit, defaultAuditPath } from './audit.mjs'
import { fingerprint, formatPreview, parseDraftJson } from './draft.mjs'
import { listAccounts, sendDraft } from './gwscli-send.mjs'

export function parseArgs(argv) {
  const args = [...argv]
  let mode = 'send'
  let draftJson = null
  let draftJsonFile = null

  while (args.length) {
    const flag = args.shift()
    if (flag === '--accounts') {
      mode = 'accounts'
    } else if (flag === '--preview' || flag === '--dry-run') {
      mode = 'preview'
    } else if (flag === '--draft-json') {
      draftJson = args.shift() ?? null
      if (draftJson == null) throw new Error('--draft-json needs a value')
    } else if (flag === '--draft-json-file') {
      draftJsonFile = args.shift() ?? null
      if (draftJsonFile == null) throw new Error('--draft-json-file needs a path')
    } else if (flag === '--help' || flag === '-h') {
      return { mode: 'help' }
    } else {
      throw new Error(`unknown argument: ${flag}`)
    }
  }

  if (mode === 'accounts' || mode === 'help') return { mode }

  if (draftJsonFile) {
    draftJson = readFileSync(draftJsonFile, 'utf8')
  }
  if (!draftJson) {
    throw new Error('pass the full draft with --draft-json so Approvals shows the exact mail')
  }
  return { mode, draftJson }
}

export async function runSend(options) {
  const draft = parseDraftJson(options.draftJson)
  const hash = fingerprint(draft)
  const preview = formatPreview(draft, hash)

  if (options.mode === 'preview') {
    return { ok: true, preview, fingerprint: hash, sent: false }
  }

  if (process.env.CLASSIFY_MAIL_SEND_MOCK === '1' && !options.send) {
    throw new Error('CLASSIFY_MAIL_SEND_MOCK=1: refusing real send (inject a mock sender in tests)')
  }

  try {
    const result = await sendDraft(draft, { send: options.send })
    const record = {
      account: draft.account,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      fingerprint: hash,
      ok: true,
      messageId: result.messageId,
    }
    ;(options.append ?? appendAudit)(options.auditPath ?? defaultAuditPath(), record)
    return {
      ok: true,
      preview,
      fingerprint: hash,
      sent: true,
      messageId: result.messageId,
      stdout: result.stdout,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const record = {
      account: draft.account,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      fingerprint: hash,
      ok: false,
      error: message,
    }
    try {
      ;(options.append ?? appendAudit)(options.auditPath ?? defaultAuditPath(), record)
    } catch {}
    return { ok: false, preview, fingerprint: hash, sent: false, error: message }
  }
}

const HELP = `mail-send — approval-gated Gmail send

  node send.mjs --draft-json '<json>'     Send after Classify approval of this exact draft
  node send.mjs --preview --draft-json …  Validate and print the preview only
  node send.mjs --accounts                List the account gwscli is signed in as (no send)

Draft JSON fields: account, to, subject, body; optional cc, bcc, attachments.
Put the full draft on --draft-json so Classify Approvals shows it. Edits need a new approval.
Briefings stay on brief (gwscli read commands only) and never call this script.
`

export async function main(argv, deps = {}) {
  const log = deps.log ?? ((text) => process.stdout.write(`${text}\n`))
  const error = deps.error ?? ((text) => process.stderr.write(`${text}\n`))

  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (err) {
    error(err instanceof Error ? err.message : String(err))
    return 2
  }

  if (parsed.mode === 'help') {
    log(HELP.trimEnd())
    return 0
  }

  if (parsed.mode === 'accounts') {
    try {
      const accounts = await (deps.listAccounts ?? listAccounts)()
      log(JSON.stringify({ accounts }, null, 2))
      return 0
    } catch (err) {
      error(err instanceof Error ? err.message : String(err))
      return 1
    }
  }

  const result = await runSend({
    mode: parsed.mode,
    draftJson: parsed.draftJson,
    send: deps.send,
    auditPath: deps.auditPath,
    append: deps.append,
  })

  if (parsed.mode === 'preview') {
    log(result.preview)
    log(JSON.stringify({ ok: true, fingerprint: result.fingerprint, sent: false }))
    return 0
  }

  if (!result.ok) {
    error(result.error ?? 'send failed')
    log(JSON.stringify({ ok: false, fingerprint: result.fingerprint, error: result.error }))
    return 1
  }

  log(JSON.stringify({
    ok: true,
    fingerprint: result.fingerprint,
    sent: true,
    messageId: result.messageId,
  }))
  return 0
}

const entry = process.argv[1]?.replace(/\\/g, '/')
if (entry?.endsWith('/send.mjs')) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`)
    process.exit(1)
  })
}
