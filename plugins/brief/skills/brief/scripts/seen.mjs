#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expandHome, loadConfig } from './config.mjs'

const KEEP = 5000

export function readSeen(file) {
  try {
    return new Set(
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line) => line.split('=')[0].trim())
        .filter(Boolean),
    )
  } catch (error) {
    if (error.code === 'ENOENT') return new Set()
    throw error
  }
}

export function unseen(file, ids) {
  const seen = readSeen(file)
  return ids.filter((id) => !seen.has(id))
}

export function mark(file, entries) {
  const seen = readSeen(file)
  const fresh = []
  for (const entry of entries) {
    const id = entry.split('=')[0].trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    fresh.push(entry.trim())
  }
  mkdirSync(dirname(file), { recursive: true })
  if (fresh.length) appendFileSync(file, `${fresh.join('\n')}\n`)
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  if (lines.length > KEEP) {
    writeFileSync(`${file}.tmp`, `${lines.slice(-KEEP).join('\n')}\n`)
    renameSync(`${file}.tmp`, file)
  }
  return fresh.length
}

function main([command, ...args]) {
  const file = expandHome(process.env.CLASSIFY_BRIEF_STATE ?? process.env.MARU_BRIEF_STATE ?? loadConfig().stateFile)
  if (command === 'filter') {
    for (const id of unseen(file, args)) console.log(id)
  } else if (command === 'mark') {
    console.log(`marked ${mark(file, args)}`)
  } else {
    console.error('usage: seen.mjs filter <id>... | mark <id>[=memo]...')
    process.exit(2)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
