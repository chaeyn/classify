/**
 * pstack (DSH port): registers the bundled pstack skills as a Host skill provider.
 *
 * The skill bodies, references, scripts, and docs under skills/ and docs/ are
 * copied from cursor/plugins (pstack 0.15.51, MIT, Lauren Tan). This file only
 * serves them to DeepSeek Harness and prepends a short DSH adaptation note.
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url))
const SKILLS_ROOT = path.join(PACKAGE_ROOT, 'skills')
const ADAPTER_PATH = path.join(PACKAGE_ROOT, 'docs', 'harness', 'dsh.md')
const DSH_HOME = process.env.DSH_HOME
const PREFERENCES_PATH = DSH_HOME ? path.join(DSH_HOME, 'pstack-prefs.md') : null
const PROVIDER_NAME = 'pstack'
const BUNDLED_RANK = 600

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'))

const candidates = catalog.skills.map((skill) => {
  const dir = path.join(SKILLS_ROOT, skill.name)
  return {
    name: skill.name,
    description: skill.description,
    invocation: {
      modelInvocable: skill.modelInvocable,
      userInvocable: skill.userInvocable,
    },
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase: { kind: 'directory', path: dir },
    path: path.join(dir, 'SKILL.md'),
    rank: BUNDLED_RANK,
    locator: skill.name,
  }
})

const byName = new Map(candidates.map((candidate) => [candidate.name, candidate]))
const originByName = new Map(catalog.skills.map((skill) => [skill.name, skill.origin]))

function adapterNote(origin) {
  const lead = origin === 'dsh-native'
    ? 'This is a DSH-native helper skill bundled with the pstack port.'
    : origin === 'cursor-team-kit'
      ? 'This skill is copied from cursor-team-kit and bundled with the pstack DSH port; apply the DSH adapter mapping where it names Cursor tools, models, or paths.'
      : 'This pstack skill was written for Cursor and has been adapted for DSH.'
  return '> **DeepSeek Harness port note.** ' + lead + ' Before following it, read the DSH adapter at `' + ADAPTER_PATH + '` once per session and apply its mapping. Most pstack skills are user-invocable only: when this skill tells you to run another pstack skill, use the `read` tool on that skill\'s `SKILL.md` under the bundled `skills/` directory and follow it. `setup-pstack` and `create-skill` are also model-invocable. Never pass Cursor tool names or Cursor model slugs to DSH tools.'
}

function preferencesNote() {
  if (PREFERENCES_PATH === null) return ''
  let text
  try {
    text = readFileSync(PREFERENCES_PATH, 'utf8').trim()
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`[pstack] cannot read ${PREFERENCES_PATH}: ${error.message}`)
    return ''
  }
  if (!text) return ''
  const quoted = text.split(/\r?\n/).map((line) => `> ${line}`).join('\n')
  return '\n\n> **User preferences (pstack).** The user owns `' + PREFERENCES_PATH + '`. Follow these preferences for all user-facing output, including replies, questions, plans, todo titles, and summaries, even where a skill below shows English wording or reply templates. Keep code, commands, identifiers, file paths, machine-significant tokens, and verbatim tool output unchanged.\n>\n' + quoted
}

const provider = {
  name: PROVIDER_NAME,
  list() {
    return Promise.resolve(candidates)
  },
  async get(candidate) {
    const entry = byName.get(candidate.name) ?? byName.get(candidate.locator)
    if (!entry) return undefined
    const raw = await readFile(entry.path, 'utf8')
    const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    return {
      name: entry.name,
      description: entry.description,
      invocation: entry.invocation,
      provider: PROVIDER_NAME,
      source: 'bundled',
      resourceBase: entry.resourceBase,
      path: entry.path,
      content:
        adapterNote(originByName.get(entry.name)) +
        preferencesNote() +
        '\n\n' +
        body.replace(/^\s+/, ''),
    }
  },
}

export const name = 'pstack'
export const inject = ['skills']

/** Register the bundled pstack skill provider on `ctx.skills`. */
export function apply(ctx) {
  ctx.skills.registerProvider(() => provider)
}
