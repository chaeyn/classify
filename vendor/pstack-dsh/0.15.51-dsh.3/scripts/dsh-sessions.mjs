#!/usr/bin/env node
/**
 * Read DeepSeek Harness session transcripts for the pstack port.
 *
 * DSH stores each session under:
 *   $DSH_HOME/sessions/--<slug-of-workspace>--/<session-id>/session.v4.jsonl.zstd
 * where <session-id> is the value of DSH_SESSION_ID (for example
 * session-6dd2a551-d02c-46f1-a34a-2f801c004223). The file is zstd-compressed
 * JSONL. This helper decompresses it with node:zlib (Node 22.15+ / 24).
 *
 * Commands:
 *   list   [--days N] [--cwd PATH] [--limit N] [--json]
 *   show   [current|latest|<session-id>] [--cwd PATH] [--tools] [--role user|assistant|all]
 *          [--max-chars N]
 *   search <text> [--days N] [--cwd PATH] [--limit N] [--json]
 *
 * It reads only the workspace named by --cwd or the current directory, never
 * every workspace, unless --cwd is pointed at another workspace on purpose.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'

const argv = process.argv.slice(2)
const command = argv.shift() ?? 'help'

function flag(name, short = null) {
  const index = argv.indexOf(`--${name}`)
  if (index !== -1) {
    argv.splice(index, 1)
    return true
  }
  if (short) {
    const shortIndex = argv.indexOf(`-${short}`)
    if (shortIndex !== -1) {
      argv.splice(shortIndex, 1)
      return true
    }
  }
  return false
}

function option(name, fallback = null) {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = argv[index + 1]
  if (value === undefined) {
    console.error(`Missing value for --${name}`)
    process.exit(2)
  }
  argv.splice(index, 2)
  return value
}

function usage() {
  console.error(`Usage:
  node dsh-sessions.mjs list [--days 7] [--cwd PATH] [--limit 50] [--json]
  node dsh-sessions.mjs show [current|latest|<session-id>] [--cwd PATH] [--tools] [--role user|assistant|all] [--max-chars 12000]
  node dsh-sessions.mjs search <text> [--days 7] [--cwd PATH] [--limit 50] [--json]

Environment: DSH_HOME (required), DSH_SESSION_ID (the current session).
Reads only the selected workspace's sessions, by default the current directory.`)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

const dshHome = process.env.DSH_HOME
if (!dshHome) fail('DSH_HOME is not set. Run this from a DeepSeek Harness session or set DSH_HOME to your DSH home.')
const sessionsRoot = path.join(dshHome, 'sessions')
if (!fs.existsSync(sessionsRoot)) fail(`No DSH session store at ${sessionsRoot}`)

function slugOf(cwd) {
  const resolved = path.resolve(cwd)
  return `--${resolved.replace(/^[/\\]+|[/\\]+$/g, '').replace(/[\\/]+/g, '-')}--`
}

function workspaceDir(cwd) {
  return path.join(sessionsRoot, slugOf(cwd))
}

function sessionDirs(cwd) {
  const dir = workspaceDir(cwd)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('session-'))
    .map((entry) => path.join(dir, entry.name))
}

function transcriptFile(dir) {
  const names = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith('session.') && name.includes('.jsonl'))
  const preferred = names.find((name) => name.endsWith('.zstd')) ?? names[0]
  return preferred ? path.join(dir, preferred) : null
}

function decompressFile(file) {
  if (!file.endsWith('.zstd')) return fs.readFileSync(file).toString('utf8')
  // DSH appends one zstd frame per flush. node:zlib's zstdDecompressSync reads
  // only the first frame, so use the zstd CLI to decode every frame. Fall back
  // to node:zlib when the CLI is unavailable (single-frame files only).
  const result = spawnSync('zstd', ['-dc', file], { maxBuffer: 512 * 1024 * 1024 })
  if (result.status === 0 && !result.error) return result.stdout.toString('utf8')
  return zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8')
}

function readEvents(dir) {
  const file = transcriptFile(dir)
  if (!file) return { file: null, events: [], mtimeMs: 0, raw: '' }
  const raw = decompressFile(file)
  const events = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      // A live session can have a partial trailing line. Skip unparsable lines.
    }
  }
  return { file, events, mtimeMs: fs.statSync(file).mtimeMs, raw }
}

function describe(dir) {
  const { events, mtimeMs, file } = readEvents(dir)
  const header = events.find((event) => event.type === 'session')
  const titleEvent = [...events].reverse().find((event) => event.type === 'session/title')
  const created = header?.createdAt ? new Date(header.createdAt).toISOString() : ''
  const title = titleEvent?.data?.title ?? ''
  return {
    id: path.basename(dir),
    file,
    title,
    cwd: header?.cwd ?? '',
    createdAt: created,
    mtimeMs: Math.round(mtimeMs),
    mtime: new Date(mtimeMs).toISOString(),
    events: events.length,
  }
}

function defaultCwd() {
  const current = process.env.DSH_SESSION_ID
  if (current && fs.existsSync(sessionsRoot)) {
    for (const entry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = path.join(sessionsRoot, entry.name, current)
      if (!fs.existsSync(dir)) continue
      const header = readEvents(dir).events.find((event) => event.type === 'session')
      if (header?.cwd) return header.cwd
    }
  }
  return process.cwd()
}

function iso(ms) {
  return ms ? new Date(ms).toISOString() : ''
}

function oneLine(text, max = 160) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function isoTimestamp(value) {
  if (!value) return '?'
  return new Date(value).toISOString()
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') parts.push('[image]')
    else if (block.type === 'reasoning') continue
    else if (typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function truncate(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n… [truncated ${text.length - max} chars; raise --max-chars to read more]`
}

function list() {
  const days = Number(option('days', '7'))
  const cwd = path.resolve(option('cwd', defaultCwd()))
  const limit = Number(option('limit', '50'))
  const json = flag('json')
  const cutoff = Date.now() - days * 86400_000
  const rows = sessionDirs(cwd)
    .map((dir) => describe(dir))
    .filter((row) => row.mtimeMs >= cutoff)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map((row) => ({ ...row, current: row.id === process.env.DSH_SESSION_ID, events: undefined, file: undefined }))
  if (json) {
    console.log(JSON.stringify(rows, null, 2))
    return
  }
  const current = process.env.DSH_SESSION_ID
  console.log(`# sessions for ${cwd} since ${iso(cutoff)}`)
  console.log('WHEN\tSESSION\tTITLE')
  for (const row of rows) {
    const marker = row.current ? ' (current)' : ''
    console.log(`${row.mtime}\t${row.id}${marker}\t${oneLine(row.title, 100)}`)
  }
  if (!rows.length) console.log('(none)')
}

function resolveSession(id, cwd) {
  const dirs = sessionDirs(cwd)
  if (!dirs.length) fail(`No sessions found for ${cwd}`)
  if (!id || id === 'current') {
    const current = process.env.DSH_SESSION_ID
    if (current) {
      const match = dirs.find((dir) => path.basename(dir) === current || path.basename(dir) === `session-${current}`)
      if (match) return match
      fail(`Current session ${current} has no transcript in ${cwd}. Pass latest or a session id.`)
    }
    id = 'latest'
  }
  if (id === 'latest') {
    return dirs
      .map((dir) => ({ dir, mtimeMs: fs.statSync(transcriptFile(dir) ?? dir).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0].dir
  }
  const wanted = id.startsWith('session-') ? id : `session-${id}`
  const match = dirs.find((dir) => path.basename(dir) === wanted)
  if (!match) fail(`Session ${wanted} not found in ${workspaceDir(cwd)}`)
  return match
}

function show() {
  const cwd = path.resolve(option('cwd', defaultCwd()))
  const id = argv.shift()
  const tools = flag('tools')
  const json = flag('json')
  const role = option('role', 'all')
  const maxChars = Number(option('max-chars', '12000'))
  const dir = resolveSession(id, cwd)
  const { events, file } = readEvents(dir)
  const header = events.find((event) => event.type === 'session')
  const titleEvent = [...events].reverse().find((event) => event.type === 'session/title')
  if (json) {
    const messages = []
    for (const event of events) {
      if (event.type === 'user/message') {
        messages.push({ role: 'user', time: event.time ?? null, text: textOfContent(event.data?.content) })
      } else if (event.type === 'assistant/message') {
        const content = event.data?.message?.content ?? []
        const text = textOfContent(content)
        if (text) messages.push({ role: 'assistant', time: event.time ?? null, text })
      }
    }
    console.log(JSON.stringify({ id: path.basename(dir), file, cwd: header?.cwd ?? cwd, title: titleEvent?.data?.title ?? '', messages }, null, 2))
    return
  }
  console.log(`# ${titleEvent?.data?.title ?? '(untitled session)'}`)
  console.log(`session: ${path.basename(dir)}`)
  console.log(`cwd: ${header?.cwd ?? cwd}`)
  console.log(`transcript: ${file}`)
  console.log('')
  for (const event of events) {
    if (event.type === 'user/message') {
      if (role !== 'all' && role !== 'user') continue
      const text = textOfContent(event.data?.content).trim()
      if (!text) continue
      console.log(`## user · ${isoTimestamp(event.time)}`)
      console.log(truncate(text, maxChars))
      console.log('')
    } else if (event.type === 'assistant/message') {
      if (role !== 'all' && role !== 'assistant') continue
      const content = event.data?.message?.content ?? []
      const texts = []
      const calls = []
      for (const block of content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) texts.push(block.text)
        else if (block?.type === 'tool-call') {
          const name = block.name ?? block.toolName ?? '?'
          calls.push(`[tool call: ${name}] ${oneLine(block.arguments, 240)}`)
        }
      }
      if (!texts.length && !(tools && calls.length)) continue
      console.log(`## assistant · ${isoTimestamp(event.time)}`)
      if (texts.length) console.log(truncate(texts.join('\n'), maxChars))
      if (tools && calls.length) console.log(calls.map((line) => `- ${line}`).join('\n'))
      console.log('')
    } else if (tools && event.type === 'tool/result') {
      if (role !== 'all' && role !== 'assistant') continue
      const message = event.data?.message
      const text = textOfContent(message?.content)
      if (text) console.log(truncate(`  ↳ ${text}`, maxChars))
      console.log('')
    }
  }
}

function search() {
  const query = argv.shift()
  if (!query) fail('search needs a text query')
  const days = Number(option('days', '7'))
  const cwd = path.resolve(option('cwd', defaultCwd()))
  const limit = Number(option('limit', '50'))
  const json = flag('json')
  const cutoff = Date.now() - days * 86400_000
  const hits = []
  for (const dir of sessionDirs(cwd)) {
    const file = transcriptFile(dir)
    if (!file) continue
    const mtimeMs = fs.statSync(file).mtimeMs
    if (mtimeMs < cutoff) continue
    let raw
    try {
      raw = decompressFile(file)
    } catch {
      continue
    }
    if (!raw.includes(query)) continue
    const meta = describe(dir)
    hits.push({ mtimeMs, mtime: meta.mtime, id: meta.id, title: meta.title, file: meta.file })
    if (hits.length >= limit) break
  }
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (json) console.log(JSON.stringify(hits, null, 2))
  else {
    console.log('WHEN\tSESSION\tTITLE')
    for (const hit of hits) console.log(`${hit.mtime}\t${hit.id}\t${oneLine(hit.title, 100)}`)
    if (!hits.length) console.log('(no match)')
  }
}

if (argv.includes('--help') || argv.includes('-h')) {
  usage()
} else if (command === 'list') {
  list()
} else if (command === 'show') {
  show()
} else if (command === 'search') {
  search()
} else {
  usage()
  process.exit(command === 'help' ? 0 : 2)
}
