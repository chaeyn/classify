import * as Dialog from '@radix-ui/react-dialog'
import * as RadioGroup from '@radix-ui/react-radio-group'
import * as Tabs from '@radix-ui/react-tabs'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { CleanupSettings } from '../runs/CleanupSettings'
import { MediaSizeSettings } from '../runs/MediaSizeSettings'
import { WorkspacesSettings } from '../runs/WorkspacesSettings'
import '../runs/runs.css'
import colorIcon from '../../../build/icon.png?url'
import outlineIcon from '../../../build/app-icons/outline.png?url'
import darkOutlineIcon from '../../../build/app-icons/dark-outline.png?url'
import { APP_ICONS, isAppIcon, type AppIcon } from '../../shared/app-icon'
import { Icon, type IconName } from './icons'
import { MacComputerSettings } from './MacComputerSettings'
import { SetupCheckSettings } from './SetupCheckSettings'
import {
  appearanceStore,
  resolveTheme,
  useMaterialNeedsRestart,
  type ThemePreference,
  type WindowMaterial,
} from './settings'
import type { SettingsSection } from './Sidebar'
import { useAssistant, useAssistantState, usePortalContainer } from './context'
import { revealSelectedTab } from './settingsTabStrip'
import { SettingsSegmented } from './SettingsSegmented'
import { ServerDefaults } from './ServerDefaults'
import { ConnectionSettings } from './ConnectionSettings'
import type { ConnectionApi } from '../../shared/connection'
import { MemorySettings } from './MemorySettings'
import { NotesSettings } from '../notes/NotesSettings'
import { WebSearchSettings } from '../websearch/WebSearchSettings'
import { TypesafeSettings } from '../typesafe/TypesafeSettings'
import { VoiceSettings } from '../voice/VoiceSettings'
import { NotificationsSettings } from './NotificationsSettings'
import { AccountSettings } from './AccountSettings'
import { DevicesSettings } from './DevicesSettings'
import { ImportSettings } from './ImportSettings'
import { DesignerSettings } from './DesignerSettings'
import { importApi } from './fakeImport'
import { useServerDevices } from './useServerDevices'
import { requestOpenConnectApps } from './connectAppsNav'
import { useServerConnectors, useServerConnectorsApi } from './useServerConnectors'
import { DiscordPresenceSettings } from './DiscordPresenceSettings'
import { UpdateSettings } from './UpdateSettings'
import { PersonNameSettings } from './PersonName'
import { Group, IconButton, Row } from './ui'
import { UsageSettings } from '../usage/UsageSettings'
import { useT, type MessageKey, type T } from '../i18n'
import { LanguagePicker } from './LanguagePicker'

export { LanguagePicker } from './LanguagePicker'

const THEMES: { id: ThemePreference; label: MessageKey }[] = [
  { id: 'system', label: 'settings.theme.system' },
  { id: 'light', label: 'settings.theme.light' },
  { id: 'dark', label: 'settings.theme.dark' },
]

const MATERIALS: { id: WindowMaterial; label: MessageKey }[] = [
  { id: 'solid', label: 'settings.material.solid' },
  { id: 'transparent', label: 'settings.material.transparent' },
]

const APP_ICON_IMAGES: Record<AppIcon, string> = {
  color: colorIcon,
  outline: outlineIcon,
  'dark-outline': darkOutlineIcon,
}

type NavigationItem = {
  id: SettingsSection
  label: MessageKey
  icon: IconName
  keywords?: readonly MessageKey[]
}

const ADVANCED_LABEL = 'settings.group.advanced' as const
const ADVANCED_COLLAPSED_KEY = 'maru.settings.advanced-collapsed'

function readAdvancedOpen(): boolean {
  try {
    return window.localStorage.getItem(ADVANCED_COLLAPSED_KEY) !== '1'
  } catch {
    return true
  }
}

function writeAdvancedOpen(open: boolean): void {
  try {
    if (open) window.localStorage.removeItem(ADVANCED_COLLAPSED_KEY)
    else window.localStorage.setItem(ADVANCED_COLLAPSED_KEY, '1')
  } catch {
    return
  }
}

const NAVIGATION: { label: MessageKey; items: NavigationItem[] }[] = [
  {
    label: 'settings.group.app',
    items: [
      {
        id: 'general',
        label: 'settings.section.general',
        icon: 'settings',
        keywords: [
          'settings.language',
          'settings.theme',
          'settings.transparency',
          'settings.appIcon',
          'system.defaults.title',
          'system.defaults.replySuggest',
          'system.defaults.replySuggestDescription',
          'system.defaults.replyStyle',
          'system.defaults.replyStyleReset',
          'system.discord.show',
        ],
      },
      {
        id: 'notifications',
        label: 'settings.section.notifications',
        icon: 'bell',
        keywords: [
          'notifications.show',
          'notifications.sound',
          'notifications.preview',
          'notifications.muteBots',
        ],
      },
      {
        id: 'updates',
        label: 'settings.section.updates',
        icon: 'cloudDownload',
        keywords: [
          'settings.version',
          'system.updates.channel',
          'system.updates.auto',
          'system.updates.channel.beta',
        ],
      },
    ],
  },
  {
    label: 'settings.group.bots',
    items: [
      { id: 'account', label: 'settings.section.models', icon: 'bolt' },
      { id: 'designer', label: 'settings.section.designer', icon: 'subagents' },
      { id: 'usage', label: 'settings.section.usage', icon: 'usage' },
      { id: 'memory', label: 'settings.section.memory', icon: 'file' },
      {
        id: 'notes',
        label: 'notes.settings.section',
        icon: 'folder',
        keywords: ['notes.settings.vault'],
      },
      {
        id: 'websearch',
        label: 'websearch.section',
        icon: 'search',
        keywords: ['websearch.providers'],
      },
      {
        id: 'teamrouting',
        label: 'typesafe.section',
        icon: 'subagents',
        keywords: ['typesafe.key'],
      },
      {
        id: 'voice',
        label: 'voice.section',
        icon: 'mic',
        keywords: [
          'voice.autoRead.label',
          'voice.engine.title',
          'voice.engine.external',
          'voice.readAloud',
          'composer.voiceInput',
        ],
      },
    ],
  },
  {
    label: 'settings.group.connections',
    items: [
      { id: 'connection', label: 'settings.section.connection', icon: 'globe' },
      { id: 'devices', label: 'settings.section.devices', icon: 'computer' },
      { id: 'connectors', label: 'settings.section.connectors', icon: 'share' },
    ],
  },
  {
    label: ADVANCED_LABEL,
    items: [
      { id: 'workspaces', label: 'settings.section.workspaces', icon: 'terminal' },
      { id: 'import', label: 'settings.section.import', icon: 'download' },
      {
        id: 'computer',
        label: 'settings.section.computer',
        icon: 'eye',
        keywords: ['system.mac.accessibility', 'system.mac.screenRecording'],
      },
      { id: 'setup', label: 'settings.section.setup', icon: 'shield' },
      { id: 'cleanup', label: 'settings.section.cleanup', icon: 'tool' },
    ],
  },
]

const compactSettings = '(max-width: 760px)'

function subscribeToSettingsWidth(listener: () => void) {
  const query = window.matchMedia?.(compactSettings)
  query?.addEventListener('change', listener)
  return () => query?.removeEventListener('change', listener)
}

function isCompactSettings() {
  return window.matchMedia?.(compactSettings)?.matches ?? false
}

function searchText(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().trim()
}

function matchesSearch(item: NavigationItem, terms: string[], t: T) {
  const labels = [item.label, ...(item.keywords ?? [])]
    .filter((key) => key !== 'settings.appIcon' || window.maru?.platform === 'darwin')
    .map((key) => searchText(t(key)))
  return terms.every((term) => labels.some((label) => label.includes(term)))
}

function isTheme(value: string): value is ThemePreference {
  return THEMES.some((theme) => theme.id === value)
}

function isMaterial(value: string): value is WindowMaterial {
  return MATERIALS.some((material) => material.id === value)
}

function General() {
  const t = useT()
  const appearance = useSyncExternalStore(appearanceStore.subscribe, appearanceStore.get)
  const needsRestart = useMaterialNeedsRestart()
  const themeChange = useRef(0)

  function changeTheme(theme: string) {
    if (!isTheme(theme)) return
    const change = ++themeChange.current
    const update = () => {
      if (change === themeChange.current) appearanceStore.set({ ...appearanceStore.get(), theme })
    }
    if (
      appearanceStore.get().material === 'transparent' ||
      typeof document.startViewTransition !== 'function' ||
      resolveTheme(appearanceStore.get().theme) === resolveTheme(theme) ||
      window.matchMedia?.('(prefers-reduced-motion: reduce), (forced-colors: active)').matches
    ) {
      update()
      return
    }

    const transition = document.startViewTransition({
      types: ['settings-theme'],
      update: () => flushSync(update),
    })
    void transition.ready.catch(() => undefined)
  }

  return (
    <>
      <PersonNameSettings />
      <Group title={t('settings.appearance')}>
        <Row label={t('settings.language')} description={t('settings.languageDescription')}>
          <LanguagePicker />
        </Row>
        <Row label={t('settings.theme')} description={t('settings.themeDescription')}>
          <SettingsSegmented
            label={t('settings.theme')}
            value={appearance.theme}
            choices={THEMES.map(({ id, label }) => ({ id, label: t(label) }))}
            onValueChange={changeTheme}
          />
        </Row>
        <Row label={t('settings.transparency')} description={t('settings.transparencyDescription')}>
          <SettingsSegmented
            label={t('settings.transparency')}
            value={appearance.material}
            choices={MATERIALS.map(({ id, label }) => ({ id, label: t(label) }))}
            onValueChange={(material) => {
              if (isMaterial(material)) appearanceStore.set({ ...appearance, material })
            }}
          />
        </Row>
        {needsRestart && (
          <Row
            label={t('settings.materialRestart')}
            description={t('settings.materialRestartDescription')}
          >
            <button
              type="button"
              className="text-button"
              data-variant="primary"
              onClick={() => void window.maru?.relaunchApp()}
            >
              {t('settings.materialRestart.action')}
            </button>
          </Row>
        )}
        {window.maru?.platform === 'darwin' && (
          <Row label={t('settings.appIcon')} description={t('settings.appIconDescription')}>
            <RadioGroup.Root
              aria-label={t('settings.appIcon')}
              className="settings-app-icons"
              orientation="horizontal"
              value={appearance.appIcon}
              onValueChange={(appIcon) => {
                if (isAppIcon(appIcon)) appearanceStore.set({ ...appearanceStore.get(), appIcon })
              }}
            >
              {APP_ICONS.map((icon) => (
                <RadioGroup.Item className="settings-app-icon" key={icon} value={icon}>
                  <img src={APP_ICON_IMAGES[icon]} alt="" width={44} height={44} />
                  {t(`settings.appIcon.${icon}`)}
                </RadioGroup.Item>
              ))}
            </RadioGroup.Root>
          </Row>
        )}
      </Group>
      <ServerDefaults />
      <DiscordPresenceSettings />
    </>
  )
}

type Props = {
  section: SettingsSection
  memoryAgentId?: string | undefined
  connection: ConnectionApi | null
  onSectionChange(section: SettingsSection): void
  onClose(): void
}

export function SettingsModal({
  section,
  memoryAgentId,
  connection,
  onSectionChange,
  onClose,
}: Props) {
  const t = useT()
  const container = usePortalContainer()
  const tabsRef = useRef<HTMLDivElement>(null)
  const advancedToggleRef = useRef<HTMLButtonElement>(null)
  const devices = useServerDevices()
  const serverPaired = devices.state !== 'off'
  const connectorsApi = useServerConnectorsApi()
  const connectorsShown = useServerConnectors(connectorsApi).state !== 'off'
  const agents = useAssistantState().index.agents
  const { store } = useAssistant()
  const [query, setQuery] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(readAdvancedOpen)
  const compact = useSyncExternalStore(subscribeToSettingsWidth, isCompactSettings)
  const groups = NAVIGATION.map(({ label, items }) => ({
    label,
    items: items.filter(({ id }) => {
      if (id === 'computer') return window.maru?.platform === 'darwin'
      if (id === 'devices' || id === 'import') return serverPaired
      if (id === 'connectors') return connectorsShown
      return true
    }),
  }))
  const sections = groups.flatMap(({ items }) => items)
  const shown = sections.some(({ id }) => id === section) ? section : 'general'
  const terms = searchText(query).split(/\s+/).filter(Boolean)
  const searching = terms.length > 0
  const matchingGroups = groups
    .map(({ label, items }) => ({
      label,
      items: searching
        ? items.filter((item) => matchesSearch(item, terms, t))
        : label === ADVANCED_LABEL && !advancedOpen
          ? items.filter(({ id }) => id === shown)
          : items,
    }))
    .filter(({ items }) => items.length > 0)

  function selectSection(value: string) {
    const next = sections.find(({ id }) => id === value)
    if (!next) return
    setQuery('')
    onSectionChange(next.id)
  }

  useLayoutEffect(() => {
    const list = tabsRef.current
    if (!list) return
    const reveal = () => {
      if (!list.contains(document.activeElement)) revealSelectedTab(list)
    }
    revealSelectedTab(list)
    if (advancedOpen && document.activeElement === advancedToggleRef.current) {
      const group = list.querySelector('[data-advanced]')
      const tab =
        group?.querySelector<HTMLElement>('[aria-selected="true"]') ??
        group?.querySelector<HTMLElement>('[role="tab"]')
      tab?.focus()
    }
    window.addEventListener('resize', reveal)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    observer?.observe(list)
    return () => {
      window.removeEventListener('resize', reveal)
      observer?.disconnect()
    }
  }, [advancedOpen, compact, shown, query, sections.length, t])
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content
            className="modal"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              if (!(event.currentTarget instanceof HTMLElement)) return
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }}
            onEscapeKeyDown={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest('[data-handles-escape]')
              ) {
                event.preventDefault()
                return
              }
              if (!query) return
              event.preventDefault()
              setQuery('')
            }}
          >
            <Tabs.Root
              className="modal-tabs"
              orientation={compact ? 'horizontal' : 'vertical'}
              activationMode="manual"
              value={shown}
              onValueChange={selectSection}
            >
              <div className="modal-nav">
                <div className="modal-nav-header">
                  <Dialog.Title className="modal-nav-title">{t('settings.title')}</Dialog.Title>
                  <Dialog.Close asChild>
                    <IconButton
                      label={t('settings.closeSettings')}
                      icon="close"
                      iconSize={16}
                      className="icon-button modal-close"
                    />
                  </Dialog.Close>
                </div>
                <label className="modal-search">
                  <Icon name="search" size={16} />
                  <input
                    className="modal-search-input"
                    type="search"
                    aria-label={t('settings.search')}
                    placeholder={t('settings.search')}
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                      const match = matchingGroups[0]?.items[0]
                      if (!match || !searching) return
                      event.preventDefault()
                      tabsRef.current?.querySelector<HTMLElement>('[role="tab"]')?.focus()
                      selectSection(match.id)
                    }}
                  />
                </label>
                {(matchingGroups.length > 0 || !searching) && (
                  <div className="modal-nav-options">
                    <Tabs.List
                      ref={tabsRef}
                      className="modal-nav-list"
                      aria-label={t('settings.sections')}
                    >
                      {matchingGroups.map(({ label, items }) => (
                        <div
                          key={label}
                          className="modal-nav-group"
                          data-advanced={label === ADVANCED_LABEL || undefined}
                          role="group"
                          aria-label={t(label)}
                        >
                          {label !== ADVANCED_LABEL && (
                            <p className="modal-nav-group-label" aria-hidden="true">
                              {t(label)}
                            </p>
                          )}
                          {items.map((item) => (
                            <Tabs.Trigger
                              key={item.id}
                              value={item.id}
                              className="modal-nav-item"
                              onClick={() => {
                                if (item.id === shown) setQuery('')
                              }}
                            >
                              <Icon name={item.icon} size={16} />
                              <span>{t(item.label)}</span>
                            </Tabs.Trigger>
                          ))}
                        </div>
                      ))}
                    </Tabs.List>
                    {!searching && (
                      <button
                        type="button"
                        ref={advancedToggleRef}
                        className="modal-nav-item modal-advanced-toggle"
                        aria-expanded={advancedOpen}
                        onClick={() => {
                          writeAdvancedOpen(!advancedOpen)
                          setAdvancedOpen(!advancedOpen)
                        }}
                      >
                        <span>{t(ADVANCED_LABEL)}</span>
                        <Icon name={advancedOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                      </button>
                    )}
                  </div>
                )}
                {matchingGroups.length === 0 && (
                  <p className="modal-nav-empty" role="status">
                    {t('settings.searchEmpty')}
                  </p>
                )}
              </div>
              {sections.map((candidate) => (
                <Tabs.Content
                  key={candidate.id}
                  value={candidate.id}
                  className="modal-body"
                  aria-label={t(candidate.label)}
                >
                  <header className="modal-header">
                    <h2 className="modal-title">{t(candidate.label)}</h2>
                  </header>
                  <div className="modal-settings-groups">
                    {candidate.id === 'general' && <General />}
                    {candidate.id === 'notifications' && <NotificationsSettings />}
                    {candidate.id === 'connection' && <ConnectionSettings api={connection} />}
                    {candidate.id === 'account' && (
                      <AccountSettings onOpenConnection={() => selectSection('connection')} />
                    )}
                    {candidate.id === 'designer' && <DesignerSettings />}
                    {candidate.id === 'memory' && <MemorySettings initialAgentId={memoryAgentId} />}
                    {candidate.id === 'notes' && <NotesSettings />}
                    {candidate.id === 'websearch' && (
                      <WebSearchSettings onOpenModels={() => selectSection('account')} />
                    )}
                    {candidate.id === 'teamrouting' && <TypesafeSettings />}
                    {candidate.id === 'voice' && <VoiceSettings />}
                    {candidate.id === 'workspaces' && <WorkspacesSettings />}
                    {candidate.id === 'devices' && (
                      <DevicesSettings
                        connection={connection?.maruServer ?? null}
                        onOpenSetup={() => selectSection('setup')}
                      />
                    )}
                    {candidate.id === 'import' && (
                      <ImportSettings
                        api={importApi()}
                        bots={agents.map((agent) => ({ id: agent.id, name: agent.name }))}
                        devices={devices}
                        platform={window.maru?.platform ?? 'linux'}
                        designer={{
                          sources: () => store.designerSources(),
                          open: async (packs) => {
                            const ensure = window.maru?.assistant?.designBots
                            if (!ensure) {
                              return {
                                ok: false as const,
                                error: t('system.import.designUnavailable'),
                              }
                            }
                            const ensured = await ensure()
                            if (!ensured.ok) return ensured
                            const result = await store.designerRecommend({
                              origin: 'import',
                              packs,
                              key: crypto.randomUUID(),
                            })
                            if (!result.ok) return result
                            if (result.status === 'empty') {
                              return {
                                ok: false as const,
                                error: t('system.import.designNone'),
                              }
                            }
                            onClose()
                            store.dispatch({
                              type: 'select-agent',
                              agentId: ensured.agentId,
                            })
                            return { ok: true as const }
                          },
                        }}
                      />
                    )}
                    {candidate.id === 'connectors' && (
                      <div className="settings-card">
                        <Row
                          label={t('settings.section.connectors')}
                          description={t('settings.connectors.description')}
                        >
                          <button
                            type="button"
                            className="text-button"
                            data-variant="primary"
                            onClick={() => {
                              onClose()
                              requestOpenConnectApps({ view: 'connected' })
                            }}
                          >
                            {t('settings.connectors.open')}
                          </button>
                        </Row>
                      </div>
                    )}
                    {candidate.id === 'setup' && <SetupCheckSettings />}
                    {candidate.id === 'computer' && <MacComputerSettings />}
                    {candidate.id === 'cleanup' && (
                      <>
                        <MediaSizeSettings />
                        <CleanupSettings />
                      </>
                    )}
                    {candidate.id === 'usage' && <UsageSettings />}
                    {candidate.id === 'updates' && <UpdateSettings />}
                  </div>
                </Tabs.Content>
              ))}
            </Tabs.Root>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
