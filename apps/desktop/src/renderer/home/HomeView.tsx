import { useMemo } from 'react'
import { currentLocale } from '../../shared/i18n'
import type { SettingsSection } from '../assistant/Sidebar'
import { useSteadyAssistantState } from '../assistant/context'
import { Icon } from '../assistant/icons'
import { appearanceStore, resolveTheme, useAppearance } from '../assistant/settings'
import { useT } from '../i18n'
import { ApprovalsCard } from './ApprovalsCard'
import { DevicesCard } from './DevicesCard'
import { HeroComposer } from './HeroComposer'
import { StatusCard } from './StatusCard'
import { TodosCard } from './TodosCard'
import { UsageCard } from './UsageCard'
import { localDateString, useHomeTodos } from './useHomeTodos'
import './home.css'

function parseDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

function formatDateLabel(value: string): string {
  const date = parseDate(value) ?? new Date()
  return new Intl.DateTimeFormat(currentLocale(), {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(date)
}

export function HomeView({
  onOpenSettings,
}: {
  readonly onOpenSettings: (section: SettingsSection) => void
}) {
  const t = useT()
  const state = useSteadyAssistantState()
  const connected = state.index.server?.kind === 'connected'
  const todos = useHomeTodos(connected)
  const appearance = useAppearance()
  const resolved = resolveTheme(appearance.theme)
  const dateLabel = useMemo(() => formatDateLabel(todos.date ?? localDateString()), [todos.date])
  const toggleTheme = () => {
    appearanceStore.set({ ...appearance, theme: resolved === 'dark' ? 'light' : 'dark' })
  }
  const nextTheme = resolved === 'dark' ? 'light' : 'dark'

  return (
    <div className="home-view" role="main" aria-label={t('home.title')}>
      <div className="home-scroll">
        <div className="home-content">
          <header className="home-head">
            <div className="home-head-title">
              <h1>{t('home.title')}</h1>
              <span className="home-date">{dateLabel}</span>
            </div>
            <button
              type="button"
              className="home-theme-pill"
              aria-label={t(nextTheme === 'light' ? 'home.theme.light' : 'home.theme.dark')}
              title={t(nextTheme === 'light' ? 'home.theme.light' : 'home.theme.dark')}
              onClick={toggleTheme}
            >
              <Icon name={nextTheme === 'light' ? 'sun' : 'moon'} size={13} />
              <span>
                {t(nextTheme === 'light' ? 'settings.theme.light' : 'settings.theme.dark')}
              </span>
            </button>
          </header>

          <HeroComposer />

          <div className="home-grid">
            <StatusCard />
            <TodosCard todos={todos} />
            <ApprovalsCard />
            <UsageCard onOpenDetails={() => onOpenSettings('usage')} />
            <DevicesCard onOpenDetails={() => onOpenSettings('devices')} />
          </div>
        </div>
      </div>
    </div>
  )
}
