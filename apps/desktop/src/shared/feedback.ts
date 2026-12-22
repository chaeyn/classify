export const FEEDBACK_CHANNELS = {
  prepare: 'feedback:prepare',
  send: 'feedback:send',
} as const

const FEEDBACK_ISSUE_URL = 'https://github.com/chaeyn/classify/issues/new'
export const FEEDBACK_TEXT_MAX = 5000

const ISSUE_URL_MAX = 6000
const TITLE_MAX = 80

type FeedbackLogName = 'main.log' | 'daemon.log'

export type FeedbackLog = {
  readonly name: FeedbackLogName
  readonly text: string
}

export type FeedbackVersions = {
  readonly app: string
  readonly build: string
  readonly platform: string
  readonly server: string | null
}

export type FeedbackDraft = {
  readonly id: string
  readonly versions: FeedbackVersions
  readonly logs: readonly FeedbackLog[]
  readonly screenshot: string | null
}

export type FeedbackChoice = {
  readonly draft: string
  readonly text: string
  readonly logs: boolean
  readonly screenshot: boolean
}

export type FeedbackResult =
  { readonly ok: true; readonly folder: string } | { readonly ok: false; readonly error: string }

export interface FeedbackApi {
  prepare(): Promise<FeedbackDraft>
  send(choice: FeedbackChoice): Promise<FeedbackResult>
}

type FeedbackIssue = {
  readonly text: string
  readonly versions: FeedbackVersions
  readonly files: readonly string[]
  readonly folder: string
}

export function feedbackVersionLines(versions: FeedbackVersions): string[] {
  return [
    `App: ${versions.app} (build ${versions.build})`,
    `Platform: ${versions.platform}`,
    `Server: ${versions.server ?? 'unknown'}`,
  ]
}

function clip(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

function issueTitle(text: string): string {
  const first = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '')
  return clip(first ?? 'Feedback', TITLE_MAX)
}

function issueBody(text: string, issue: FeedbackIssue): string {
  return [
    text,
    '',
    '### Versions',
    ...feedbackVersionLines(issue.versions).map((line) => `- ${line}`),
    '',
    '### Files',
    `Saved in the "${issue.folder}" folder in Downloads: ${issue.files.join(', ')}. Drag them into this issue.`,
  ].join('\n')
}

export function feedbackIssueUrl(issue: FeedbackIssue): string {
  const title = issueTitle(issue.text)
  const url = (text: string) =>
    `${FEEDBACK_ISSUE_URL}?${new URLSearchParams({ title, body: issueBody(text, issue) }).toString()}`
  const text = issue.text.trim()
  const whole = url(text)
  if (whole.length <= ISSUE_URL_MAX) return whole
  const chars = [...text]
  let low = 0
  let high = chars.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (url(`${chars.slice(0, middle).join('')}…`).length <= ISSUE_URL_MAX) low = middle
    else high = middle - 1
  }
  return url(`${chars.slice(0, low).join('')}…`)
}
