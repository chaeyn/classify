import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

export const SEND_COMMAND = ['gmail', 'send_message']
export const ATTACHMENT_LIMIT = 1024 * 1024

const EMAILS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

export function buildSendArgs(draft, read = readFileSync) {
  const args = [
    ...SEND_COMMAND,
    `--to=${JSON.stringify(draft.to)}`,
    `--subject=${draft.subject}`,
    `--body=${draft.body}`,
  ]
  if (draft.cc.length) args.push(`--cc=${JSON.stringify(draft.cc)}`)
  if (draft.bcc.length) args.push(`--bcc=${JSON.stringify(draft.bcc)}`)
  if (draft.attachments.length) {
    let total = 0
    const files = draft.attachments.map((path) => {
      const content = read(path)
      total += content.length
      return { filename: basename(path), content: Buffer.from(content).toString('base64') }
    })
    if (total > ATTACHMENT_LIMIT) {
      throw new Error('attachments over 1 MB: put a Drive link in the body instead')
    }
    args.push(`--attachments=${JSON.stringify(files)}`)
  }
  return args
}

export const PROFILE_COMMAND = ['people', 'get_user_profile']

const PROMPT =
  /ALLOW_ONCE|ALLOW_TOOL|\[y\/n\]|\(y\/n\)|press enter|\b(?:approve|allow|confirm|continue|proceed)\b[^\n]*\?\s*$/im

function promptError(args, text) {
  const line =
    text
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  return new Error(
    `gwscli ${args.slice(0, 2).join(' ')} asked for an answer ("${line.slice(0, 160)}"). Classify runs gwscli with no input, so nobody can answer it. Run the command once in a terminal to see what it asks.`,
  )
}

export function runGwscli(args, { timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CLASSIFY_GWSCLI_BIN ?? 'gwscli', args, {
      env: { ...process.env, GWSCLI_TELEMETRY_ENABLED: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error(`gwscli ${args.slice(0, 2).join(' ')}: timed out`))
    }, timeout)
    const watch = (chunk, append) => {
      append(String(chunk))
      if (PROMPT.test(stdout) || PROMPT.test(stderr)) {
        child.kill()
        finish(promptError(args, `${stdout}\n${stderr}`))
      }
    }
    child.stdout.on('data', (chunk) => watch(chunk, (text) => (stdout += text)))
    child.stderr.on('data', (chunk) => watch(chunk, (text) => (stderr += text)))
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code === 0) return finish(null, { stdout })
      const reason = stderr.trim().split('\n').at(-1) || `exit ${code}`
      finish(new Error(`gwscli ${args.slice(0, 2).join(' ')} failed: ${reason}`))
    })
  })
}

export async function signedInAccount(deps = {}) {
  const run = deps.run ?? runGwscli
  let stdout
  try {
    ;({ stdout } = await run(PROFILE_COMMAND, {}))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`cannot confirm the account gwscli is signed in as: ${reason}`)
  }
  const emails = [...new Set((stdout.match(EMAILS) ?? []).map((email) => email.toLowerCase()))]
  if (emails.length !== 1) {
    throw new Error(
      'cannot confirm the account gwscli is signed in as: gwscli people get_user_profile named no single email. Sign in with the people scope (see the skill) and try again.',
    )
  }
  return emails[0]
}

export async function listAccounts(deps = {}) {
  return [await signedInAccount(deps)]
}

export async function sendDraft(draft, deps = {}) {
  const args = buildSendArgs(draft, deps.read)
  if (deps.send) {
    const result = await deps.send(args)
    return { stdout: result.stdout ?? '', messageId: result.messageId ?? null }
  }
  const account = await signedInAccount(deps)
  if (account !== draft.account.toLowerCase()) {
    throw new Error(`gwscli is signed in as ${account}, not ${draft.account}`)
  }
  const run = deps.run ?? runGwscli
  const { stdout } = await run(args, {})
  return { stdout, messageId: extractMessageId(stdout) }
}

export function extractMessageId(stdout) {
  const text = stdout.trim()
  if (!text) return null
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.id === 'string') return parsed.id
    if (typeof parsed?.messageId === 'string') return parsed.messageId
    if (typeof parsed?.result?.id === 'string') return parsed.result.id
    if (typeof parsed?.message?.id === 'string') return parsed.message.id
  } catch {}
  const match = text.match(/\b(?:message[_ ]?id|id)[=:\s]+([A-Za-z0-9_<@.-]+)/i)
  return match?.[1] ?? null
}
