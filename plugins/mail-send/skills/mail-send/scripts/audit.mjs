import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export function defaultAuditPath() {
  return (
    process.env.CLASSIFY_MAIL_SEND_AUDIT ??
    process.env.MARU_MAIL_SEND_AUDIT ??
    `${process.env.HOME ?? ''}/.local/state/maru/mail-send-audit.jsonl`
  )
}

export function auditLine(entry) {
  return `${JSON.stringify({
    at: entry.at ?? new Date().toISOString(),
    account: entry.account,
    to: entry.to,
    cc: entry.cc ?? [],
    bcc: entry.bcc ?? [],
    subject: entry.subject,
    fingerprint: entry.fingerprint,
    ok: entry.ok,
    error: entry.error ?? null,
    messageId: entry.messageId ?? null,
  })}\n`
}

export function appendAudit(path, entry) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  appendFileSync(path, auditLine(entry), { mode: 0o600 })
}
