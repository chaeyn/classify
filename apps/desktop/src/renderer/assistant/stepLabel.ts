import type { IconName } from './icons'
import type { RunStep, WorkStepKind } from '../../shared/assistant'
import { t, type MessageKey, type T } from '../i18n'
import { toolDisplayName } from '../../shared/tool-name-words'

type StepFace = {
  icon: IconName
  label: string
  detail?: string
}

const QUERY_MAX = 48
const COMMAND_MAX = 80
const LABEL_MAX = 160
const RAW_MAX = 140

type StepLabelSource = Pick<RunStep, 'tool' | 'title' | 'input' | 'status'> & {
  kind?: WorkStepKind
  purpose?: string
}

const SEARCH_TOOLS = new Set([
  'search',
  'search_files',
  'grep',
  'rg',
  'glob',
  'toolsearch',
  'web_search',
])
const SHELL_TOOLS = new Set([
  'shell',
  'bash',
  'exec',
  'command',
  'process',
  'exec_command',
  'run_terminal_command',
  'execute',
])
const EDIT_TOOLS = new Set([
  'edit',
  'write',
  'multiedit',
  'notebookedit',
  'apply_patch',
  'search_replace',
  'move',
  'delete',
])
const READ_TOOLS = new Set(['read', 'read_file', 'list_dir'])
const WEB_TOOLS = new Set(['web_search', 'web_fetch', 'webfetch', 'browser', 'fetch'])
const MEMORY_TOOLS = new Set(['memory_search', 'memory_get'])
const CONNECTOR_TOOLS = new Set(['connector_search', 'connector_call'])
const WORKER_TOOLS = new Set(['worker', 'sessions_spawn', 'task', 'agent'])
const SCREEN_TOOLS = new Set([
  'mac_screenshot',
  'screenshot',
  'screen_capture',
  'take_screenshot',
  'capture_screen',
])
const KNOWN_TOOLS = new Set([
  ...SEARCH_TOOLS,
  ...SHELL_TOOLS,
  ...EDIT_TOOLS,
  ...READ_TOOLS,
  ...WEB_TOOLS,
  ...MEMORY_TOOLS,
  ...CONNECTOR_TOOLS,
  ...WORKER_TOOLS,
  ...SCREEN_TOOLS,
  'connector_search',
  'history',
  'memory_search',
  'memory_get',
  'read',
  'write',
  'web_fetch',
  'browser',
  'connector_call',
  'worker',
  'sessions_spawn',
])

const SETTLED_SUMMARY_KEYS: Partial<Record<MessageKey, MessageKey>> = {
  'chat.thread.working': 'chat.step.summary.activity',
  'chat.step.runningCommand': 'chat.step.summary.command',
  'chat.step.checkingCommand': 'chat.step.summary.commandStatus',
  'chat.step.searching': 'chat.step.summary.search',
  'chat.step.searchingIn': 'chat.step.summary.searchIn',
  'chat.step.searchingFor': 'chat.step.summary.searchFor',
  'chat.step.searchingConnectors': 'chat.step.summary.connectorSearch',
  'chat.step.searchingConnectedItems': 'chat.step.summary.searchConnected',
  'chat.step.checkingConnectedItems': 'chat.step.summary.checkConnected',
  'chat.step.callingConnector': 'chat.step.summary.connector',
  'chat.step.searchingHistory': 'chat.step.summary.history',
  'chat.step.searchingHistoryFor': 'chat.step.summary.historyFor',
  'chat.step.searchingMemory': 'chat.step.summary.memory',
  'chat.step.searchingMemoryFor': 'chat.step.summary.memoryFor',
  'chat.step.readingFile': 'chat.step.summary.readFile',
  'chat.step.readingName': 'chat.step.summary.readName',
  'chat.step.writingFile': 'chat.step.summary.writeFile',
  'chat.step.writingName': 'chat.step.summary.writeName',
  'chat.step.editingFile': 'chat.step.summary.editFile',
  'chat.step.editingName': 'chat.step.summary.editName',
  'chat.step.readingPage': 'chat.step.summary.readPage',
  'chat.step.checkingTabs': 'chat.step.summary.tabs',
  'chat.step.usingBrowser': 'chat.step.summary.browser',
  'chat.step.browsingWeb': 'chat.step.summary.web',
  'chat.step.takingScreenshot': 'chat.step.summary.screenshot',
}

const KIND_ICONS: Record<WorkStepKind, IconName> = {
  shell: 'terminal',
  edit: 'code',
  read: 'file',
  search: 'search',
  web: 'globe',
  screen: 'computer',
  skill: 'sparkles',
  connector: 'bolt',
  worker: 'subagents',
  memory: 'chip',
  other: 'fileCode',
}

export function kindIcon(kind: WorkStepKind): IconName {
  return KIND_ICONS[kind]
}

export function stepKindOf(
  step: Pick<StepLabelSource, 'tool' | 'kind' | 'input' | 'title'>,
): WorkStepKind {
  if (step.kind) return step.kind
  const normalized = normalizeTool(step.tool)
  if (normalized.startsWith('mcp__maru__')) {
    return stepKindOf({ ...step, tool: normalized.slice('mcp__maru__'.length), kind: undefined })
  }
  if (normalized.startsWith('mcp__')) return 'connector'
  const args = readArgs(step) ?? {}
  if (normalized === 'skill' || skillNameFromArgs(args, normalized) !== null) return 'skill'
  if (SHELL_TOOLS.has(normalized)) return 'shell'
  if (EDIT_TOOLS.has(normalized)) return 'edit'
  if (READ_TOOLS.has(normalized)) return 'read'
  if (WEB_TOOLS.has(normalized)) return 'web'
  if (SEARCH_TOOLS.has(normalized) || normalized === 'history') return 'search'
  if (MEMORY_TOOLS.has(normalized)) return 'memory'
  if (WORKER_TOOLS.has(normalized)) return 'worker'
  if (CONNECTOR_TOOLS.has(normalized)) return 'connector'
  if (
    SCREEN_TOOLS.has(normalized) ||
    normalized.endsWith('_screenshot') ||
    normalized.includes('screen_capture')
  ) {
    return 'screen'
  }
  return 'other'
}

export function stepSkillName(step: StepLabelSource): string | null {
  const raw = normalizeTool(step.tool)
  const tool = raw.startsWith('mcp__maru__') ? raw.slice('mcp__maru__'.length) : raw
  const args = readArgs(step) ?? {}
  const name = skillNameFromArgs(args, tool)
  return name ? name : null
}

function botMessageLabel(step: StepLabelSource): string {
  if (step.status === 'running') return t('chat.step.sendingToBot')
  return step.status === 'done' ? t('chat.step.sentToBot') : t('chat.step.sendToBot')
}

export function presentStep(step: StepLabelSource): StepFace {
  const kind = stepKindOf(step)
  const icon = kindIcon(kind)
  const purpose = step.purpose?.trim()
  if (purpose) return bound({ icon, label: purpose })
  const rawTool = normalizeTool(step.tool)
  const tool = rawTool.startsWith('mcp__maru__') ? rawTool.slice('mcp__maru__'.length) : rawTool
  if (tool === 'sessions_send') return { icon, label: botMessageLabel(step) }
  const args = readArgs(step)
  if (kind === 'shell') return bound(shellFace(tool, args, step))
  if (kind === 'skill') return bound(skillFace(tool, args, step, icon))
  if (kind === 'connector' && tool.startsWith('mcp__')) {
    const mcp = mcpFace(tool)
    if (mcp) return bound({ ...mcp, icon })
  }
  if (args) {
    const labeled = labelFromArgs(tool, args, kind, icon)
    if (labeled) return bound(labeled)
  }
  const title = step.title.trim()
  if (title && !isRawOutput(title)) {
    return bound({ icon, label: toolDisplayName(title) })
  }
  return bound({ icon, label: t(genericKey(tool, kind)) })
}

export function presentStepSummary(step: StepLabelSource): StepFace {
  const kind = stepKindOf(step)
  const icon = kindIcon(kind)
  const purpose = step.purpose?.trim()
  if (purpose) return bound({ icon, label: purpose })
  const rawTool = normalizeTool(step.tool)
  const tool = rawTool.startsWith('mcp__maru__') ? rawTool.slice('mcp__maru__'.length) : rawTool
  const args = readArgs(step) ?? {}
  if (tool === 'sessions_send') return { icon, label: botMessageLabel(step) }
  const translate = step.status === 'running' ? t : settledSummary
  if (kind === 'skill') {
    return bound({ icon, label: skillLabel(stepSkillName(step), step.status === 'running') })
  }
  if (kind === 'shell') {
    if (tool === 'process' && textArg(args, 'action') === 'poll') {
      return bound({ icon, label: translate('chat.step.checkingCommand') })
    }
    return bound({ icon, label: translate('chat.step.runningCommand') })
  }
  if (kind === 'screen') return bound({ icon, label: translate('chat.step.takingScreenshot') })
  return bound({ icon, label: summaryLabel(tool, args, translate, kind) })
}

const settledSummary: T = (key, params) => t(SETTLED_SUMMARY_KEYS[key] ?? key, params)

function summaryLabel(
  tool: string,
  args: Record<string, unknown>,
  translate: T,
  kind: WorkStepKind,
): string {
  if (tool === 'process' && textArg(args, 'action') === 'poll') {
    return translate('chat.step.checkingCommand')
  }
  if (tool === 'connector_search') return translate('chat.step.searchingConnectors')
  if (tool === 'connector_call' || tool.startsWith('mcp__')) {
    const action = tool === 'connector_call' ? textArg(args, 'tool') : tool.split('__').at(-1)
    return translate(connectorSummaryKey(action ?? ''))
  }
  if (tool === 'browser') return translate(browserActionKey(args))
  if (SEARCH_TOOLS.has(tool)) {
    const location = fileLabel('chat.step.searchingIn', args, translate)
    if (location) return location
  }
  return specificLabel(tool, args, translate) ?? translate(genericKey(tool, kind))
}

function connectorSummaryKey(action: string): MessageKey {
  const words = action.toLowerCase().split(/[^a-z]+/)
  if (words.some((word) => word === 'search' || word === 'find' || word === 'lookup')) {
    return 'chat.step.searchingConnectedItems'
  }
  if (
    words.some((word) => word === 'read' || word === 'get' || word === 'list' || word === 'fetch')
  ) {
    return 'chat.step.checkingConnectedItems'
  }
  return 'chat.step.callingConnector'
}

function bound(face: StepFace): StepFace {
  const detail = face.detail?.trim()
  return {
    icon: face.icon,
    label: clip(face.label, LABEL_MAX),
    ...(detail ? { detail: clip(detail, COMMAND_MAX) } : {}),
  }
}

function normalizeTool(tool: string): string {
  const normalized = tool
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  if (normalized === 'websearch') return 'web_search'
  if (normalized === 'webfetch') return 'web_fetch'
  return normalized
}

function mcpFace(tool: string): StepFace | null {
  const parts = tool.split('__')
  if (parts[0] !== 'mcp' || parts.length < 3) return null
  const service = capitalize(parts[1] ?? '')
  const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ').trim()
  if (!service || !action) return null
  return { icon: 'bolt', label: `${service}: ${action}` }
}

function readArgs(step: { title: string; input: string | null }): Record<string, unknown> | null {
  const fromInput = parseObject(step.input)
  if (fromInput) return fromInput
  const trimmed = step.input?.trim() ?? ''
  if (trimmed === '' || trimmed === '{}') return parseObject(step.title)
  return null
}

function parseObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    if (Object.keys(parsed).length === 0) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function labelFromArgs(
  tool: string,
  args: Record<string, unknown>,
  kind: WorkStepKind,
  icon: IconName,
): StepFace | null {
  const specific = specificLabel(tool, args)
  if (specific) return { icon, label: specific }
  const description = textArg(args, 'description')
  if (description && !isRawOutput(description)) return { icon, label: description }
  if (KNOWN_TOOLS.has(tool) || kind !== 'other') return { icon, label: t(genericKey(tool, kind)) }
  return null
}

function specificLabel(
  tool: string,
  args: Record<string, unknown>,
  translate: T = t,
): string | null {
  if (tool === 'connector_search')
    return searchLabel('chat.step.searchingConnectorsFor', args, translate)
  if (SEARCH_TOOLS.has(tool)) return searchLabel('chat.step.searchingFor', args, translate)
  if (tool === 'history') return searchLabel('chat.step.searchingHistoryFor', args, translate)
  if (MEMORY_TOOLS.has(tool)) {
    return (
      searchLabel('chat.step.searchingMemoryFor', args, translate) ??
      memoryPathLabel(args, translate)
    )
  }
  if (tool === 'read') return fileLabel('chat.step.readingName', args, translate)
  if (tool === 'write') return fileLabel('chat.step.writingName', args, translate)
  if (EDIT_TOOLS.has(tool)) return fileLabel('chat.step.editingName', args, translate)
  if (tool === 'web_fetch' || tool === 'fetch') return fetchLabel(args, translate)
  if (tool === 'browser') return browserLabel(args)
  if (tool === 'connector_call') return connectorLabel(args)
  if (tool === 'worker' || tool === 'sessions_spawn' || tool === 'task' || tool === 'agent') {
    return workerLabel(args)
  }
  return null
}

function shellFace(
  tool: string,
  args: Record<string, unknown> | null,
  step: StepLabelSource,
): StepFace {
  const parsed = args ?? {}
  const command =
    commandOf(parsed) ??
    rawCommandOf(step.input) ??
    (tool === 'process' && textArg(parsed, 'action') === 'poll'
      ? null
      : step.title
        ? commandFromTitle(tool, step.title)
        : null)
  const description = textArg(parsed, 'description')
  const title = step.title.trim()
  const titleFallback =
    !command && title && !isRawOutput(title) && title.toLowerCase() !== tool.replace(/_/g, ' ')
      ? firstLine(title)
      : null
  const detail = command ? firstLine(command) : titleFallback
  if (tool === 'process' && textArg(parsed, 'action') === 'poll' && !command) {
    return { icon: 'terminal', label: t('chat.step.checkingCommand') }
  }
  if (description && !isRawOutput(description)) {
    return {
      icon: 'terminal',
      label: clip(description, COMMAND_MAX),
      ...(detail ? { detail } : {}),
    }
  }
  const running = step.status === 'running'
  return {
    icon: 'terminal',
    label: running ? t('chat.step.runningCommand') : t('chat.step.ranCommand'),
    ...(detail ? { detail } : {}),
  }
}

export function stepCommandText(step: StepLabelSource): string | null {
  const tool = normalizeTool(step.tool)
  const args = readArgs(step) ?? {}
  const fromArgs = commandOf(args) ?? rawCommandOf(step.input)
  if (fromArgs) return fromArgs
  if (tool === 'process' && textArg(args, 'action') === 'poll') return null
  return step.title ? commandFromTitle(tool, step.title) : null
}

function skillFace(
  tool: string,
  args: Record<string, unknown> | null,
  step: StepLabelSource,
  icon: IconName,
): StepFace {
  const name = skillNameFromArgs(args ?? {}, tool)
  return { icon, label: skillLabel(name || null, step.status === 'running') }
}

function skillLabel(name: string | null, running: boolean): string {
  if (name) return t(running ? 'chat.step.usingSkill' : 'chat.step.usedSkill', { name })
  return t(running ? 'chat.step.usingASkill' : 'chat.step.usedASkill')
}

function skillNameFromArgs(args: Record<string, unknown>, tool: string): string | null {
  if (tool === 'skill') {
    return textArg(args, 'skill') ?? textArg(args, 'name') ?? ''
  }
  const path = textArg(args, 'path') ?? textArg(args, 'file_path') ?? textArg(args, 'file')
  if (tool === 'read' && path?.startsWith('skill:')) return baseName(path)
  return null
}

function rawCommandOf(input: string | null): string | null {
  if (!input) return null
  const trimmed = input.trim()
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return null
  return trimmed
}

function commandFromTitle(tool: string, title: string): string | null {
  const text = title.trim()
  if (!text) return null
  const names = [tool.replace(/_/g, ' '), tool].filter((name) => name.length > 0)
  for (const name of names) {
    if (text.toLowerCase() === name.toLowerCase()) return null
    if (text.toLowerCase().startsWith(`${name.toLowerCase()} `)) {
      const rest = text.slice(name.length + 1).trim()
      if (rest) return rest
    }
  }
  return null
}

function firstLine(value: string): string {
  for (const line of value.split('\n')) {
    const cleaned = line.replace(/\s+/g, ' ').trim()
    if (cleaned) return cleaned
  }
  return ''
}

function searchLabel(key: MessageKey, args: Record<string, unknown>, translate: T): string | null {
  const query = textArg(args, 'query') ?? textArg(args, 'q') ?? textArg(args, 'pattern')
  if (!query) return null
  return translate(key, { query: quoted(query) })
}

function memoryPathLabel(args: Record<string, unknown>, translate: T): string | null {
  const path = textArg(args, 'path') ?? textArg(args, 'file')
  if (!path) return null
  return translate('chat.step.searchingMemoryFor', { query: quoted(baseName(path)) })
}

function fileLabel(key: MessageKey, args: Record<string, unknown>, translate: T): string | null {
  const path = textArg(args, 'path') ?? textArg(args, 'file_path') ?? textArg(args, 'file')
  if (!path) return null
  return translate(key, { name: baseName(path) })
}

function fetchLabel(args: Record<string, unknown>, translate: T): string | null {
  const url = textArg(args, 'url') ?? textArg(args, 'uri')
  if (!url) return null
  return translate('chat.step.readingName', { name: shortUrl(url) })
}

function browserLabel(args: Record<string, unknown>): string {
  const description = textArg(args, 'description')
  if (description && !isRawOutput(description)) return description
  return t(browserActionKey(args))
}

function browserActionKey(args: Record<string, unknown>): MessageKey {
  return /tab/i.test(textArg(args, 'action') ?? '')
    ? 'chat.step.checkingTabs'
    : 'chat.step.usingBrowser'
}

function connectorLabel(args: Record<string, unknown>): string | null {
  const connection = textArg(args, 'connection')
  const toolName = textArg(args, 'tool')
  if (!connection && !toolName) return null
  return toolDisplayName(`${connection ?? 'connector'} ${toolName ?? 'call'}`)
}

function workerLabel(args: Record<string, unknown>): string {
  const title = textArg(args, 'title') ?? textArg(args, 'label') ?? textArg(args, 'name')
  if (title && !isRawOutput(title)) return t('chat.step.startedWorkerNamed', { title })
  return t('chat.step.startedWorker')
}

function commandOf(args: Record<string, unknown>): string | null {
  for (const key of ['command', 'cmd', 'script']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((item) => typeof item === 'string')
    ) {
      return value.join(' ')
    }
  }
  return null
}

function textArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function baseName(path: string): string {
  const trimmed = path.trim()
  if (trimmed.startsWith('skill:')) {
    const name = trimmed.slice('skill:'.length).trim()
    return name || 'skill'
  }
  const parts = trimmed.split(/[/\\]/).filter((part) => part.length > 0)
  return parts.at(-1) ?? trimmed
}

function shortUrl(value: string): string {
  try {
    const url = new URL(value)
    const path = url.pathname === '/' ? '' : url.pathname
    return clip(`${url.host}${path}`, 60)
  } catch {
    return clip(value, 60)
  }
}

function quoted(value: string): string {
  const inner = clip(value.replaceAll('"', "'").replace(/\s+/g, ' ').trim(), QUERY_MAX)
  return `"${inner}"`
}

function capitalize(value: string): string {
  const words = value.replace(/[_-]+/g, ' ').trim()
  if (!words) return words
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function clip(value: string, max: number): string {
  const text = value.trim()
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

function isRawOutput(value: string): boolean {
  const text = value.trim()
  if (!text || text.length > RAW_MAX) return true
  if (/^https?:\/\//i.test(text)) return true
  if (/^(?:\/|~\/|\.\/|[A-Za-z]:\\)/.test(text)) return true
  if (/PNG image data|JFIF|GIF89a|image data/i.test(text)) return true
  if (/artifact-[\w-]+\s+\d/.test(text)) return true
  if (/^Exit code\b/i.test(text)) return true
  return isJsonBlob(text)
}

function isJsonBlob(value: string): boolean {
  if (!value.startsWith('{') && !value.startsWith('[')) return false
  try {
    const parsed = JSON.parse(value) as unknown
    return typeof parsed === 'object' && parsed !== null
  } catch {
    return false
  }
}

function genericKey(tool: string, kind: WorkStepKind): MessageKey {
  if (tool === 'connector_search') return 'chat.step.searchingConnectors'
  if (tool === 'history') return 'chat.step.searchingHistory'
  if (tool === 'web_fetch' || tool === 'fetch') return 'chat.step.readingPage'
  if (tool === 'browser') return 'chat.step.usingBrowser'
  if (tool === 'connector_call') return 'chat.step.callingConnector'
  if (tool === 'worker' || tool === 'sessions_spawn') return 'chat.step.startedWorker'
  switch (kind) {
    case 'shell':
      return 'chat.step.command'
    case 'edit':
      return 'chat.step.editingFile'
    case 'read':
      return 'chat.step.readingFile'
    case 'search':
      return 'chat.step.searching'
    case 'web':
      return 'chat.step.browsingWeb'
    case 'screen':
      return 'chat.step.takingScreenshot'
    case 'skill':
      return 'chat.step.usingASkill'
    case 'connector':
      return 'chat.step.callingConnector'
    case 'worker':
      return 'chat.step.startedWorker'
    case 'memory':
      return 'chat.step.searchingMemory'
    default:
      return 'chat.step.summary.activity'
  }
}
