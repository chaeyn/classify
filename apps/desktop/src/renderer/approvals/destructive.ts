import type { ApprovalRequest } from '../../shared/approvals'

const COMMAND_START = String.raw`(?:^|[\s;&|(\x60/"'])`
const COMMAND_END = String.raw`(?=$|[\s;&|)\x60"'])`

const DESTRUCTIVE_PATTERNS: readonly RegExp[] = [
  new RegExp(`${COMMAND_START}(?:rm|rmdir|unlink|shred)${COMMAND_END}`),
  /\bgit\s+push\b.*\s(?:--force(?:-with-lease)?|-f)\b/,
  /\bgit\s+reset\b.*\s--hard\b/,
  /\bgit\s+clean\b.*\s-[a-zA-Z]*f/,
  new RegExp(`${COMMAND_START}dd\\s`),
  /\bmkfs\b/,
  /\b(?:chmod|chown)\b.*\s-[a-zA-Z]*R/,
  /\bdrop\s+(?:table|database)\b/i,
  /\bdelete\s+from\b/i,
  /\btruncate\b/i,
  /\bkill\s+-(?:9|KILL|SIGKILL)\b/,
  /\b(?:shutdown|reboot|halt|poweroff)\b/,
  /\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/,
  /\bsudo\b/,
  /\bgog\b[\s\S]*\s(?:gmail\s+)?send(?:\s|$)/,
  /\bgwscli\b[\s\S]*\s(?:gmail\s+(?:send_message|reply|forward)|calendar\s+respond_to_event)(?:\s|$)/,
  /\b(?:maru-)?mail-send\b/,
  /\bsend\.mjs\b[\s\S]*--draft-json\b/,
]

const HIGH_SEVERITIES: ReadonlySet<string> = new Set(['critical', 'high'])

export function looksDestructive(request: Pick<ApprovalRequest, 'action' | 'severity'>): boolean {
  if (request.severity !== null && HIGH_SEVERITIES.has(request.severity.toLowerCase())) return true
  return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(request.action))
}
