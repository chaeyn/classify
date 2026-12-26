import * as Tooltip from '@radix-ui/react-tooltip'
import { useLanguage, useT } from '../i18n'
import { useUsageFeed } from '../usage/feed'
import { composerUsage, type RingWindow } from './composerUsage'
import { usePortalContainer } from './context'
import { requestOpenSettings } from './settingsNav'
import './composer-usage.css'

const RADIUS = 6
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

type Translate = ReturnType<typeof useT>

export function ComposerUsageRing({
  provider,
  account,
  identity,
  now = Date.now,
}: {
  provider?: string
  account?: string
  identity?: string
  now?: () => number
}) {
  const t = useT()
  const language = useLanguage()
  const container = usePortalContainer()
  const usage = composerUsage(useUsageFeed(), provider, account, identity)
  if (usage === null) return null
  const clock = now()
  const percent = Math.round(usage.used)
  const label = t('composer.usage.label', { percent })
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="composer-usage"
          data-tone={usage.tone}
          aria-label={`${label}. ${t('composer.usage.open')}`}
          onClick={() => requestOpenSettings('usage')}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <circle className="composer-usage-track" cx="8" cy="8" r={RADIUS} />
            <circle
              className="composer-usage-value"
              cx="8"
              cy="8"
              r={RADIUS}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - usage.used / 100)}
            />
          </svg>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal container={container}>
        <Tooltip.Content
          className="tooltip composer-usage-tip"
          side="top"
          sideOffset={6}
          collisionPadding={8}
        >
          {usage.windows.map((window, index) => (
            <span key={index} className="composer-usage-line">
              {windowLine(t, window, language, clock)}
            </span>
          ))}
          <span className="composer-usage-read">
            {usage.refreshing
              ? t('composer.usage.refreshing')
              : readLine(t, usage.checkedAt, clock)}
          </span>
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

function windowLine(t: Translate, window: RingWindow, language: string, clock: number): string {
  const span = t(window.span === 'fiveHour' ? 'composer.usage.fiveHour' : 'composer.usage.week')
  const name = window.name === null ? span : `${window.name} ${span}`
  const percent = Math.round(window.usedPercent)
  const reset = resetText(window.resetsAt, language, clock)
  return reset === null
    ? t('composer.usage.windowNoReset', { window: name, percent })
    : t('composer.usage.window', { window: name, percent, reset })
}

function resetText(resetsAt: string | null, language: string, clock: number): string | null {
  const at = resetsAt === null ? Number.NaN : Date.parse(resetsAt)
  if (!Number.isFinite(at) || at <= clock) return null
  const locale = language === 'ko' ? 'ko-KR' : 'en-US'
  const format: Intl.DateTimeFormatOptions =
    at - clock < DAY_MS
      ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { month: 'short', day: 'numeric' }
  return new Intl.DateTimeFormat(locale, format).format(at)
}

function readLine(t: Translate, checkedAt: string, clock: number): string {
  const at = Date.parse(checkedAt)
  const minutes = Number.isFinite(at) ? Math.floor(Math.max(0, clock - at) / MINUTE_MS) : 0
  if (minutes < 1) return t('composer.usage.readJustNow')
  if (minutes < 60) return t('composer.usage.readMinutes', { count: minutes })
  return t('composer.usage.readHours', { count: Math.floor(minutes / 60) })
}
