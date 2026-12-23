import type { ClassifyServerReach } from '../../shared/connection'
import { redact } from '../log'

type FeedbackRedaction = {
  readonly secrets: readonly (string | undefined)[]
  readonly literals: readonly string[]
  readonly home: string
}

const TOKENS: readonly RegExp[] = [
  /\bgh[opusr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
]
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const PRIVATE_HOST =
  /\b(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+(?:local|lan|internal|ts\.net)\b/gi
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d|\.\d)/g
const LOOPBACK_NAMES = new Set(['localhost', '::1', '[::1]'])

function isLoopback(name: string): boolean {
  return LOOPBACK_NAMES.has(name.toLowerCase()) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)
}

function literalPattern(literal: string): RegExp {
  const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![A-Za-z0-9-])${escaped}(?![A-Za-z0-9-])`, 'gi')
}

export function redactFeedback(
  text: string,
  { secrets, literals, home }: FeedbackRedaction,
): string {
  let out = home.length > 1 ? text.split(home).join('~') : text
  out = redact(out, secrets)
  for (const pattern of TOKENS) out = out.replace(pattern, '<redacted>')
  out = out.replace(BEARER, '$1<redacted>')
  out = out.replace(EMAIL, '<email>')
  const hosts = literals
    .map((literal) => literal.trim())
    .filter((literal) => literal.length >= 2 && !isLoopback(literal))
    .sort((left, right) => right.length - left.length)
  for (const host of hosts) out = out.replace(literalPattern(host), '<host>')
  out = out.replace(PRIVATE_HOST, '<host>')
  return out.replace(IPV4, (match, first: string, ...rest: unknown[]) => {
    const octets = [first, ...rest.slice(0, 3)].map(Number)
    if (octets.some((octet) => octet > 255) || octets[0] === 127) return match
    return '<host>'
  })
}

function reachHost(reach: ClassifyServerReach): string {
  if (reach.kind === 'ssh') return reach.host.split('@').pop() ?? ''
  if (reach.kind === 'key') {
    const relay = reach.relays[0]
    if (relay === undefined) return reach.server
    try {
      return new URL(relay).hostname
    } catch {
      return reach.server
    }
  }
  try {
    return new URL(reach.url).hostname
  } catch {
    return ''
  }
}

export function feedbackLiterals(hostname: string, reach: ClassifyServerReach | null): string[] {
  const names = [hostname, hostname.split('.')[0] ?? '', reach ? reachHost(reach) : '']
  return [...new Set(names.filter((name) => name !== ''))]
}
