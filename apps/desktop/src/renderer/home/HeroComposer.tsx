import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import type { Delivery } from '../assistant/timeline'
import { composerDrafts } from '../assistant/composerDrafts'
import { HOME_DRAFT_KEY } from './model'
import { useAssistant, usePortalContainer } from '../assistant/context'
import { isImeComposing } from '../assistant/escapeStop'
import { Icon } from '../assistant/icons'
import { revealChatPane } from '../workspace/workspaceStore'
import { useT } from '../i18n'
import {
  defaultHomeTarget,
  pickerAgents,
  targetName,
  targetSessionKey,
  visibleAgents,
  type HomeTarget,
} from './model'
import { useHomeRoster } from './useHomeRoster'

type SendStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working'; readonly name: string; readonly target: HomeTarget }
  | {
      readonly kind: 'done'
      readonly name: string
      readonly target: HomeTarget
      readonly handed: boolean
    }
  | { readonly kind: 'error'; readonly name: string; readonly target: HomeTarget | null }

export function HeroComposer() {
  const t = useT()
  const container = usePortalContainer()
  const { store } = useAssistant()
  const roster = useHomeRoster()
  const { agents, hiddenIds, orderedTeams, pinnedIds, botOrder, groups } = roster
  const defaults = useMemo(
    () => defaultHomeTarget(agents, hiddenIds, orderedTeams),
    [agents, hiddenIds, orderedTeams],
  )
  const visible = useMemo(() => visibleAgents(agents, hiddenIds), [agents, hiddenIds])
  const pickableAgents = useMemo(
    () => pickerAgents(agents, hiddenIds, pinnedIds, botOrder),
    [agents, hiddenIds, pinnedIds, botOrder],
  )
  const [picked, setPicked] = useState<HomeTarget | null>(null)
  const pickedValid =
    picked === null
      ? null
      : picked.kind === 'team'
        ? groups.some((group) => group.id === picked.group.id)
          ? picked
          : null
        : visible.some((agent) => agent.id === picked.agent.id)
          ? {
              kind: 'agent' as const,
              agent: visible.find((agent) => agent.id === picked.agent.id) ?? picked.agent,
            }
          : null
  const target = pickedValid ?? defaults.target
  const [text, setText] = useState(() => composerDrafts.get(HOME_DRAFT_KEY))
  const [status, setStatus] = useState<SendStatus>({ kind: 'idle' })
  const [sending, setSending] = useState(false)
  const timer = useRef<number | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const hintId = useId()

  useEffect(() => {
    composerDrafts.set(HOME_DRAFT_KEY, text)
  }, [text])

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  useLayoutEffect(() => {
    const element = textarea.current
    if (!element) return
    element.style.height = 'auto'
    const height = Math.min(132, Math.max(40, element.scrollHeight))
    element.style.height = `${height}px`
  }, [text])

  const pickTarget = (next: HomeTarget) => {
    setPicked(next)
    setStatus({ kind: 'idle' })
  }

  const viewChat = (chatTarget: HomeTarget) => {
    if (chatTarget.kind === 'team') {
      store.dispatch({
        type: 'select-group',
        groupId: chatTarget.group.id,
        coordinatorId: chatTarget.group.coordinatorId,
        sessionKey: chatTarget.group.sessionKey,
      })
    } else {
      store.dispatch({ type: 'select-agent', agentId: chatTarget.agent.id })
    }
    revealChatPane()
  }

  const submit = async () => {
    const trimmed = text.trim()
    if (!trimmed || sending) return
    if (!target) {
      setStatus({ kind: 'error', name: '', target: null })
      return
    }
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    setSending(true)
    setStatus({ kind: 'working', name: targetName(target), target })
    let delivery: Delivery | null = null
    await store.send(trimmed, [], targetSessionKey(target), {
      onDelivery: (result) => {
        delivery = result
      },
    })
    setSending(false)
    const result = delivery as Delivery | null
    if (result?.state === 'delivered') {
      setText('')
      composerDrafts.set(HOME_DRAFT_KEY, '')
      const handed =
        target.kind === 'team' ||
        (defaults.pmAgent !== null && target.agent.id === defaults.pmAgent.id) ||
        (defaults.mainTeam !== null && target.agent.id === defaults.mainTeam.coordinatorId)
      setStatus({ kind: 'done', name: targetName(target), target, handed })
      timer.current = window.setTimeout(() => {
        setStatus((current) => (current.kind === 'done' ? { kind: 'idle' } : current))
      }, 4000)
    } else {
      setStatus({ kind: 'error', name: targetName(target), target })
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    if (isImeComposing(event.nativeEvent)) return
    event.preventDefault()
    void submit()
  }

  const hint = defaults.pmAgent
    ? t('home.hero.hintPm', { name: defaults.pmAgent.name })
    : t('home.hero.hintDefault')

  const statusNode =
    status.kind === 'working' ? (
      <span className="home-hero-working">
        <span className="home-spinner" aria-hidden="true" />
        {t('home.hero.statusWorking', { name: status.name })}
      </span>
    ) : status.kind === 'done' ? (
      <span className="home-hero-done">
        {t(status.handed ? 'home.hero.statusDone' : 'home.hero.statusDoneBot', {
          name: status.name,
        })}
        <button type="button" className="home-link-button" onClick={() => viewChat(status.target)}>
          {t('home.hero.viewChat')}
        </button>
      </span>
    ) : status.kind === 'error' ? (
      <span className="home-hero-error" role="alert">
        {t('home.hero.sendFailed')}
        <button type="button" className="home-link-button" onClick={() => void submit()}>
          {t('home.hero.retry')}
        </button>
      </span>
    ) : null

  return (
    <section className="home-hero" aria-labelledby="home-hero-title">
      <h2 className="home-hero-title" id="home-hero-title">
        {t('home.hero.title')}
      </h2>
      <p className="home-hero-sub">
        {t(defaults.pmAgent ? 'home.hero.subtitlePm' : 'home.hero.subtitle')}
      </p>
      <div className="home-composer">
        <textarea
          ref={textarea}
          className="home-composer-input"
          rows={2}
          value={text}
          placeholder={t('home.hero.placeholder')}
          aria-label={t('home.hero.placeholder')}
          aria-describedby={hintId}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          disabled={sending}
        />
        <div className="home-composer-bar">
          <div className="home-composer-left">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className="home-target-pill"
                  aria-label={`${t('home.hero.target')}: ${targetName(target) || t('home.hero.pickerLabel')}`}
                  disabled={!target}
                >
                  <Icon name="subagents" size={12} />
                  <span>{targetName(target) || t('home.hero.pickerLabel')}</span>
                  <Icon name="chevronDown" size={10} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal container={container}>
                <DropdownMenu.Content
                  className="menu home-target-menu"
                  side="bottom"
                  align="start"
                  sideOffset={4}
                >
                  {orderedTeams.length > 0 && (
                    <>
                      <DropdownMenu.Label className="menu-label">
                        {t('sidebar.teams')}
                      </DropdownMenu.Label>
                      {orderedTeams.map((group) => {
                        const candidate: HomeTarget = { kind: 'team', group }
                        const selected = target?.kind === 'team' && target.group.id === group.id
                        return (
                          <DropdownMenu.Item
                            key={group.id}
                            className="menu-item"
                            data-selected={selected || undefined}
                            onSelect={() => pickTarget(candidate)}
                          >
                            <span>{group.name}</span>
                            {selected && <Icon name="check" size={12} />}
                          </DropdownMenu.Item>
                        )
                      })}
                    </>
                  )}
                  {pickableAgents.length > 0 && (
                    <>
                      <DropdownMenu.Label className="menu-label">
                        {t('sidebar.bots')}
                      </DropdownMenu.Label>
                      {pickableAgents.map((agent) => {
                        const candidate: HomeTarget = { kind: 'agent', agent }
                        const selected = target?.kind === 'agent' && target.agent.id === agent.id
                        return (
                          <DropdownMenu.Item
                            key={agent.id}
                            className="menu-item"
                            data-selected={selected || undefined}
                            onSelect={() => pickTarget(candidate)}
                          >
                            <span>{agent.name}</span>
                            {selected && <Icon name="check" size={12} />}
                          </DropdownMenu.Item>
                        )
                      })}
                    </>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <span className="home-composer-hint" id={hintId}>
              {hint}
            </span>
          </div>
          <button
            type="button"
            className="home-send-button"
            data-ready={text.trim() && !sending ? 'true' : undefined}
            aria-label={t('home.hero.send')}
            title={t('home.hero.send')}
            disabled={!text.trim() || sending || !target}
            onClick={() => void submit()}
          >
            <Icon name="arrowUp" size={16} />
          </button>
        </div>
      </div>
      <p className="home-hero-status" role={status.kind === 'error' ? 'alert' : 'status'}>
        {statusNode}
      </p>
    </section>
  )
}
