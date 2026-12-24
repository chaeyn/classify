import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { looksLikeSecret } from './record.mjs'

export const MAX_TURNS = 200
export const TURN_CHARS = 2000
const TITLE_CHARS = 200
const JSONL_TAIL_BYTES = 1024 * 1024
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g

function claudeProjectDirs(env) {
  const dirs = [env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude')].filter((dir) => typeof dir === 'string' && dir)
  return [...new Set(dirs)].map((dir) => join(dir, 'projects'))
}

export function claudeSessionPath(cwd, sessionId, env = process.env) {
  const roots = claudeProjectDirs(env)
  for (const projects of roots) {
    const expected = join(projects, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`)
    if (existsSync(expected)) return expected
  }
  for (const projects of roots) {
    try {
      for (const folder of readdirSync(projects)) {
        const candidate = join(projects, folder, `${sessionId}.jsonl`)
        if (existsSync(candidate)) return candidate
      }
    } catch {}
  }
  return null
}

export function readJsonlTail(path) {
  let fd
  try {
    const { size } = statSync(path)
    const length = Math.min(size, JSONL_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    fd = openSync(path, 'r')
    readSync(fd, buffer, 0, length, size - length)
    const text = buffer.toString('utf8')
    return length < size ? text.slice(text.indexOf('\n') + 1) : text
  } catch {
    return ''
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function clean(text, max) {
  const flat = text.replace(CONTROL_CHARS, ' ').trim()
  if (looksLikeSecret(flat)) return '[redacted]'
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const str = (value) => (typeof value === 'string' ? value : '')

export function claudeToolTitle(name, input) {
  const file = str(input.file_path) || str(input.notebook_path)
  const detail =
    name === 'Bash'
      ? str(input.description) || str(input.command)
      : file
        ? basename(file)
        : str(input.pattern) ||
          str(input.url) ||
          str(input.query) ||
          str(input.description) ||
          str(input.prompt)
  const firstLine = detail.split('\n')[0] ?? ''
  return clean(firstLine ? `${name} ${firstLine}` : name, TITLE_CHARS)
}

function isInjected(text) {
  return /^<(?:command-|local-command-|system-reminder|bash-)/.test(text) || text.startsWith('Caveat:')
}

export function claudeTranscript(jsonl) {
  const turns = []
  const tools = new Map()
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!entry || entry.isMeta || entry.isSidechain) continue
    if (entry.type !== 'user' && entry.type !== 'assistant') continue
    const content = entry.message?.content
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const text = block.text.trim()
        if (!text || (entry.type === 'user' && isInjected(text))) continue
        turns.push({ kind: entry.type, text: clean(text, TURN_CHARS) })
      } else if (block?.type === 'tool_use' && typeof block.name === 'string') {
        const tool = block.name.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64) || 'tool'
        const turn = { kind: 'tool', tool, title: claudeToolTitle(block.name, block.input ?? {}) }
        if (typeof block.id === 'string') tools.set(block.id, turn)
        turns.push(turn)
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const turn = tools.get(block.tool_use_id)
        if (turn) turn.status = block.is_error ? 'error' : 'done'
      }
    }
  }
  return turns.slice(-MAX_TURNS)
}

export function claudeTurnEnded(jsonl) {
  let ended = false
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!entry || entry.isMeta || entry.isSidechain) continue
    if (entry.type === 'assistant') ended = entry.message?.stop_reason === 'end_turn'
    else if (entry.type === 'user') {
      const content = entry.message?.content
      const text = typeof content === 'string' ? content.trim() : ''
      if (!(text && isInjected(text))) ended = false
    }
  }
  return ended
}
