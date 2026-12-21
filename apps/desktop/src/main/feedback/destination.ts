import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  feedbackIssueUrl,
  feedbackVersionLines,
  type FeedbackLog,
  type FeedbackResult,
  type FeedbackVersions,
} from '../../shared/feedback'

export type FeedbackBundle = {
  readonly text: string
  readonly versions: FeedbackVersions
  readonly logs: readonly FeedbackLog[]
  readonly screenshot: Buffer | null
}

export interface FeedbackDestination {
  deliver(bundle: FeedbackBundle): Promise<FeedbackResult>
}

type GithubIssueDeps = {
  readonly downloads: string
  readonly now: () => Date
  readonly showFolder: (path: string) => void
  readonly openExternal: (url: string) => Promise<void>
}

const pad = (value: number) => String(value).padStart(2, '0')

function folderName(at: Date): string {
  const day = `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  const time = `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`
  return `Classify feedback ${day} ${time}`
}

function feedbackText(bundle: FeedbackBundle): string {
  return `${bundle.text}\n\n${feedbackVersionLines(bundle.versions).join('\n')}\n`
}

export function githubIssueDestination(deps: GithubIssueDeps): FeedbackDestination {
  return {
    async deliver(bundle) {
      const folder = join(deps.downloads, folderName(deps.now()))
      const files: [string, string | Buffer][] = [
        ['feedback.txt', feedbackText(bundle)],
        ...bundle.logs.map((log): [string, string] => [log.name, `${log.text}\n`]),
        ...(bundle.screenshot ? [['screenshot.png', bundle.screenshot] as [string, Buffer]] : []),
      ]
      try {
        await mkdir(folder, { recursive: true })
        for (const [name, data] of files) await writeFile(join(folder, name), data, { mode: 0o600 })
        deps.showFolder(folder)
        await deps.openExternal(
          feedbackIssueUrl({
            text: bundle.text,
            versions: bundle.versions,
            files: files.map(([name]) => name),
            folder: basename(folder),
          }),
        )
        return { ok: true, folder }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
