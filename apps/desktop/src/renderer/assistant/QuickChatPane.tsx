import { lazy, Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { FeatureMissing } from '@chaeyn/classify-protocol'
import type { Agent, Message, Run, RunStep } from '../../shared/assistant'
import type { QuickResult } from '../../shared/quick'
import { useT } from '../i18n'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { SearchSuggestionsFrame } from '../websearch/SearchSuggestions'
import { AgentAvatar } from './Avatar'
import { useResolvedAppearance } from './botAppearance'
import { hasOpenDialogOrMenu, isImeComposing, isPlainEscape } from './escapeStop'
import { Icon } from './icons'
import { getQuickApi } from './quickClient'
import { presentStepSummary } from './stepLabel'
import { directBackgroundTurnIds, hiddenInDirectChat } from './timeline'
import { showToast } from './toasts'
import { IconButton } from './ui'
import './quick-chat.css'

const Markdown = lazy(() => import('./Markdown').then((mod) => ({ default: mod.Markdown })))

const SERVER_REFUSAL_TITLE = 'Not allowed in Quick chat'
const SERVER_REFUSAL_REASON =
  'Quick chat is read-only. To change anything, continue in the main chat.'
const MAX_TIMEOUT_MS = 2_147_483_647

type LoadedState =
  | { readonly state: 'loading' }
  | {
      readonly state: 'ready'
      readonly conversation: string | null
      readonly expiresAt: string | null
      readonly messages: readonly Message[]
      readonly run: Run | null
    }
  | { readonly state: 'outdated'; readonly missing: FeatureMissing }
  | { readonly state: 'offline' }
  | { readonly state: 'error'; readonly error: string }

function upsertMessage(messages: readonly Message[], next: Message): Message[] {
  const index = messages.findIndex((item) => item.id === next.id)
  if (index < 0) return [...messages, next]
  const copy = [...messages]
  copy[index] = next
  return copy
}

function questionIdFor(messages: readonly Message[], index: number): string | null {
  const reply = messages[index]
  if (!reply || reply.role !== 'assistant' || reply.failure) return null
  if (reply.serverTurnId) {
    const matched = messages.find(
      (candidate) => candidate.role === 'user' && candidate.serverTurnId === reply.serverTurnId,
    )
    if (matched) return matched.id
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = messages[i]
    if (candidate?.role === 'user') return candidate.id
  }
  return null
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `quick-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function QuickStepRow({ message }: { message: Message }) {
  const t = useT()
  const tool = message.tool
  if (!tool) return null
  if (message.error) {
    const title = tool.title === SERVER_REFUSAL_TITLE ? t('chat.quick.refusedTitle') : tool.title
    const reason =
      tool.output === SERVER_REFUSAL_REASON
        ? t('chat.quick.refusedReason')
        : (tool.output ?? message.text)
    return (
      <div className="quick-chat-step" data-denied="true" role="status">
        <div className="quick-chat-step-head">
          <Icon name="shield" size={14} />
          <span className="quick-chat-step-title">{title}</span>
        </div>
        {reason && reason !== title && <p className="quick-chat-step-reason">{reason}</p>}
      </div>
    )
  }
  const face = presentStepSummary({
    tool: tool.tool,
    title: tool.title,
    input: tool.input,
    status: tool.status ?? 'done',
  })
  return (
    <>
      <div className="quick-chat-step">
        <Icon name={face.icon} size={13} />
        <span className="quick-chat-step-label">{face.label}</span>
      </div>
      {tool.suggestions && <SearchSuggestionsFrame html={tool.suggestions.html} />}
    </>
  )
}

function LiveSteps({ steps }: { steps: readonly RunStep[] }) {
  if (steps.length === 0) return null
  return (
    <>
      {steps.map((step) => {
        const face = presentStepSummary({
          tool: step.tool,
          title: step.title,
          input: step.input,
          status: step.status,
        })
        return (
          <div
            key={step.id}
            className="quick-chat-step"
            data-running={step.status === 'running' ? 'true' : undefined}
          >
            <Icon name={face.icon} size={13} />
            <span className="quick-chat-step-label">{face.label}</span>
          </div>
        )
      })}
    </>
  )
}

function errorFrom<T>(result: Exclude<QuickResult<T>, { ok: true }>): LoadedState {
  if (result.code === 'outdated') return { state: 'outdated', missing: result.missing }
  if (result.code === 'offline') return { state: 'offline' }
  return { state: 'error', error: result.error }
}

export function QuickChatPane({
  agent,
  narrow = false,
  onClose,
  onContinued,
}: {
  agent: Agent
  narrow?: boolean
  onClose(): void
  onContinued?(botId: string): void
}) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const feature = useServerFeature('quick.open')
  const [loaded, setLoaded] = useState<LoadedState>({ state: 'loading' })
  const [round, setRound] = useState(0)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [continuingId, setContinuingId] = useState<string | null>(null)
  const [continuedIds, setContinuedIds] = useState<Readonly<Record<string, true>>>({})
  const continueKeys = useRef(new Map<string, string>())
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)

  const reload = useCallback(() => {
    setLoaded({ state: 'loading' })
    setContinuedIds({})
    continueKeys.current.clear()
    setRound((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!narrow) return
    const overlay = overlayRef.current
    const parent = overlay?.parentElement
    if (!overlay || !parent) return
    const siblings: Array<{ element: HTMLElement; previous: string | null }> = []
    for (const child of Array.from(parent.children)) {
      if (child === overlay || !(child instanceof HTMLElement)) continue
      siblings.push({ element: child, previous: child.getAttribute('aria-hidden') })
      child.setAttribute('aria-hidden', 'true')
    }
    return () => {
      for (const { element, previous } of siblings) {
        if (previous === null) element.removeAttribute('aria-hidden')
        else element.setAttribute('aria-hidden', previous)
      }
    }
  }, [narrow])

  const quickApi = feature.kind === 'ready' ? getQuickApi() : null

  useEffect(() => {
    if (!quickApi) return
    let live = true

    const unsubscribe = quickApi.subscribe((event) => {
      if (!live) return
      setLoaded((current) => {
        if (current.state !== 'ready') return current
        if (event.type === 'cleared') {
          if (event.bot !== agent.id) return current
          return {
            state: 'ready',
            conversation: null,
            expiresAt: null,
            messages: [],
            run: null,
          }
        }
        if (current.conversation !== event.conversation) return current
        if (event.type === 'message') {
          return { ...current, messages: upsertMessage(current.messages, event.message) }
        }
        if (event.type === 'run') {
          return { ...current, run: event.run.state === 'running' ? event.run : null }
        }
        return { ...current, messages: event.messages, run: event.run }
      })
    })

    void quickApi.open(agent.id).then((result) => {
      if (!live) return
      if (!result.ok) {
        setLoaded(errorFrom(result))
        return
      }
      setLoaded({
        state: 'ready',
        conversation: result.value.conversation,
        expiresAt: result.value.expiresAt,
        messages: result.value.messages,
        run: result.value.run,
      })
    })

    return () => {
      live = false
      unsubscribe()
    }
  }, [agent.id, quickApi, round])

  const expiresAt = loaded.state === 'ready' ? loaded.expiresAt : null
  const conversationId = loaded.state === 'ready' ? loaded.conversation : null

  useEffect(() => {
    if (!expiresAt || !conversationId) return
    const api = getQuickApi()
    if (!api) return
    const remaining = Date.parse(expiresAt) - Date.now()
    if (!Number.isFinite(remaining)) return
    const expire = () => {
      void api.clear(agent.id)
    }
    if (remaining <= 0) {
      expire()
      return
    }
    const timer = window.setTimeout(expire, Math.min(remaining, MAX_TIMEOUT_MS))
    return () => window.clearTimeout(timer)
  }, [agent.id, conversationId, expiresAt])

  const messageCount = loaded.state === 'ready' ? loaded.messages.length : 0
  const activeRun =
    loaded.state === 'ready' && loaded.run?.state === 'running' && loaded.run.background !== true
      ? loaded.run
      : null
  const activeRunId = activeRun?.runId ?? null
  const running = activeRunId !== null
  const stopping = activeRunId !== null && stoppingRunId === activeRunId
  const draftLength = activeRun?.draft.length ?? 0
  const backgroundTurnIds =
    loaded.state === 'ready'
      ? directBackgroundTurnIds(loaded.messages, loaded.run ? [loaded.run] : [])
      : null

  useEffect(() => {
    const scroller = scrollRef.current
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [messageCount, running, draftLength])

  const adjustHeight = (element: HTMLTextAreaElement) => {
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 120)}px`
  }

  const handleSend = async () => {
    const text = draft.trim()
    if (!text || sending || loaded.state !== 'ready') return
    const api = getQuickApi()
    if (!api) return
    setSending(true)
    let conversation = loaded.conversation
    if (!conversation) {
      const opened = await api.open(agent.id)
      if (!opened.ok) {
        setSending(false)
        if (opened.code === 'outdated') {
          setLoaded({ state: 'outdated', missing: opened.missing })
        } else {
          showToast(t('chat.quick.sendFailed', { error: opened.error }), undefined, {
            tone: 'error',
          })
        }
        return
      }
      conversation = opened.value.conversation
      setLoaded({
        state: 'ready',
        conversation: opened.value.conversation,
        expiresAt: opened.value.expiresAt,
        messages: opened.value.messages,
        run: opened.value.run,
      })
    }
    setDraft('')
    if (inputRef.current) inputRef.current.style.height = 'auto'
    const result = await api.send(conversation, text)
    setSending(false)
    if (!result.ok) {
      setDraft(text)
      if (result.code === 'outdated') {
        setLoaded({ state: 'outdated', missing: result.missing })
      } else {
        showToast(t('chat.quick.sendFailed', { error: result.error }), undefined, { tone: 'error' })
      }
    }
  }

  const handleStop = useCallback(async () => {
    if (loaded.state !== 'ready' || !loaded.conversation || !activeRunId || stopping) return
    const api = getQuickApi()
    if (!api) return
    const runId = activeRunId
    setStoppingRunId(runId)
    const result = await api.stop(loaded.conversation).catch(() => ({ ok: false as const }))
    if (!result.ok) {
      setStoppingRunId((current) => (current === runId ? null : current))
    }
  }, [activeRunId, loaded, stopping])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isPlainEscape(event) || event.defaultPrevented) return
      if (isImeComposing(event)) return
      if (hasOpenDialogOrMenu(document)) return
      if (running && document.activeElement === inputRef.current) {
        event.preventDefault()
        if (!stopping && !event.repeat) void handleStop()
        return
      }
      if (event.repeat) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleStop, onClose, running, stopping])

  const handleRetry = async (turnId: string) => {
    if (loaded.state !== 'ready' || !loaded.conversation) return
    const api = getQuickApi()
    if (!api) return
    const result = await api.retry(loaded.conversation, turnId)
    if (!result.ok) {
      showToast(t('chat.store.retryFailed', { error: result.error }), undefined, { tone: 'error' })
    }
  }

  const handleClear = async () => {
    if (clearing || loaded.state !== 'ready') return
    const api = getQuickApi()
    if (!api) return
    setClearing(true)
    const result = await api.clear(agent.id)
    setClearing(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        setLoaded({ state: 'outdated', missing: result.missing })
      } else {
        showToast(t('chat.quick.clearFailed', { error: result.error }), undefined, {
          tone: 'error',
        })
      }
      return
    }
    setContinuedIds({})
    continueKeys.current.clear()
    setLoaded({
      state: 'ready',
      conversation: null,
      expiresAt: null,
      messages: [],
      run: null,
    })
  }

  const handleContinue = async (questionId: string) => {
    if (loaded.state !== 'ready' || !loaded.conversation || continuingId !== null) return
    const api = getQuickApi()
    if (!api) return
    const key = continueKeys.current.get(questionId) ?? createId()
    continueKeys.current.set(questionId, key)
    setContinuingId(questionId)
    const result = await api.continueInMain(loaded.conversation, questionId, key)
    setContinuingId(null)
    if (!result.ok) {
      if (result.code === 'outdated') {
        setLoaded({ state: 'outdated', missing: result.missing })
      } else {
        showToast(t('chat.quick.continueFailed', { error: result.error }), undefined, {
          tone: 'error',
        })
      }
      return
    }
    setContinuedIds((current) => ({ ...current, [questionId]: true }))
    showToast(t('chat.quick.continuedToast', { name: appearance.displayName }))
    onContinued?.(agent.id)
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event.nativeEvent)) return
    if (isPlainEscape(event)) {
      if (hasOpenDialogOrMenu(event.currentTarget.ownerDocument)) return
      if (running) {
        event.preventDefault()
        if (!stopping && !event.repeat) void handleStop()
      }
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void handleSend()
    }
  }

  const canClear =
    feature.kind === 'ready' &&
    loaded.state === 'ready' &&
    (loaded.messages.length > 0 || running) &&
    !clearing

  const showClear = feature.kind === 'ready' && loaded.state === 'ready'

  const pane = (
    <aside
      id="quick-chat-pane"
      className="right-rail quick-chat-pane"
      data-narrow={narrow ? 'true' : undefined}
      aria-labelledby="quick-chat-title"
    >
      <header className="quick-chat-header">
        <div className="quick-chat-identity">
          <span className="quick-chat-avatar">
            <AgentAvatar id={agent.id} name={agent.name} size="sm" variant="character" />
          </span>
          <div className="quick-chat-titles">
            <h2 id="quick-chat-title" className="quick-chat-name">
              {appearance.displayName}
            </h2>
            <span className="quick-chat-badge">{t('chat.quick.title')}</span>
          </div>
        </div>
        <div className="quick-chat-actions">
          {showClear && (
            <button
              type="button"
              className="text-button quick-chat-clear"
              data-size="sm"
              disabled={!canClear}
              onClick={() => void handleClear()}
            >
              {clearing ? t('chat.quick.clearing') : t('chat.quick.clear')}
            </button>
          )}
          <IconButton label={t('chat.quick.close')} icon="close" iconSize={14} onClick={onClose} />
        </div>
      </header>

      {feature.kind === 'missing' ? (
        <div className="quick-chat-state">
          <UpdateNeeded missing={feature.missing} onUpdated={reload} />
        </div>
      ) : feature.kind === 'checking' ? (
        <div className="quick-chat-state">
          <p className="quick-chat-state-note">{t('chat.quick.loading')}</p>
        </div>
      ) : !quickApi || loaded.state === 'offline' ? (
        <div className="quick-chat-state">
          <p className="quick-chat-state-note">{t('chat.quick.offline')}</p>
        </div>
      ) : loaded.state === 'loading' ? (
        <div className="quick-chat-state">
          <p className="quick-chat-state-note">{t('chat.quick.loading')}</p>
        </div>
      ) : loaded.state === 'outdated' ? (
        <div className="quick-chat-state">
          <UpdateNeeded missing={loaded.missing} onUpdated={reload} />
        </div>
      ) : loaded.state === 'error' ? (
        <div className="quick-chat-state">
          <p className="status-line" data-tone="error" role="alert">
            <span className="status-line-dot" aria-hidden="true" />
            <span>{t('chat.quick.failed', { error: loaded.error })}</span>
          </p>
          <button type="button" className="text-button" data-size="sm" onClick={reload}>
            {t('chat.quick.retry')}
          </button>
        </div>
      ) : (
        <>
          <div className="quick-chat-notice" role="note">
            <Icon name="bolt" size={13} />
            <span>{t('chat.quick.notice', { name: appearance.displayName })}</span>
          </div>

          <div
            ref={scrollRef}
            className="quick-chat-scroll"
            role="log"
            aria-label={t('chat.quick.messagesLabel')}
          >
            {loaded.messages.length === 0 && !running ? (
              <div className="quick-chat-empty">
                <span className="quick-chat-empty-mark" aria-hidden="true">
                  <Icon name="bolt" size={18} />
                </span>
                <p className="quick-chat-empty-title">
                  {t('chat.quick.emptyTitle', { name: appearance.displayName })}
                </p>
                <p className="quick-chat-empty-hint">{t('chat.quick.emptyHint')}</p>
              </div>
            ) : (
              <div className="quick-chat-messages">
                {loaded.messages.map((message, index) => {
                  if (message.display === false) return null
                  if (backgroundTurnIds && hiddenInDirectChat(message, backgroundTurnIds))
                    return null
                  if (message.role === 'tool') {
                    return <QuickStepRow key={message.id} message={message} />
                  }
                  if (message.role === 'user') {
                    return (
                      <div key={message.id} className="quick-chat-message" data-role="user">
                        <div className="quick-chat-bubble">{message.text}</div>
                      </div>
                    )
                  }
                  if (message.failure) {
                    const retryTurnId = message.failure.turnId
                    return (
                      <div
                        key={message.id}
                        className="quick-chat-message"
                        data-role="assistant"
                        data-error="true"
                      >
                        <div className="quick-chat-failure" role="alert">
                          <p className="quick-chat-failure-text">{message.failure.error}</p>
                          {retryTurnId && (
                            <button
                              type="button"
                              className="text-button"
                              data-size="sm"
                              onClick={() => void handleRetry(retryTurnId)}
                            >
                              {t('chat.quick.retry')}
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  }
                  if (message.role === 'assistant') {
                    const questionId = questionIdFor(loaded.messages, index)
                    const continued = questionId !== null && Boolean(continuedIds[questionId])
                    const continuing = questionId !== null && continuingId === questionId
                    return (
                      <div key={message.id} className="quick-chat-message" data-role="assistant">
                        <div className="quick-chat-reply">
                          <Suspense fallback={<p className="plain-text">{message.text}</p>}>
                            <Markdown text={message.text} />
                          </Suspense>
                        </div>
                        {questionId && (
                          <div className="quick-chat-reply-actions">
                            <button
                              type="button"
                              className="quick-chat-continue"
                              disabled={continuing || continuingId !== null}
                              data-continued={continued ? 'true' : undefined}
                              onClick={() => void handleContinue(questionId)}
                            >
                              <Icon name={continued ? 'check' : 'reply'} size={13} />
                              <span>
                                {continuing
                                  ? t('chat.quick.continuing')
                                  : continued
                                    ? t('chat.quick.continued')
                                    : t('chat.quick.continueInMain')}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  }
                  return (
                    <p key={message.id} className="quick-chat-system">
                      {message.text}
                    </p>
                  )
                })}
                {running && activeRun && (
                  <div className="quick-chat-message" data-role="assistant" data-streaming="true">
                    <LiveSteps steps={activeRun.steps} />
                    {activeRun.draft ? (
                      <div className="quick-chat-reply">
                        <Suspense fallback={<p className="plain-text">{activeRun.draft}</p>}>
                          <Markdown text={activeRun.draft} streaming />
                        </Suspense>
                      </div>
                    ) : (
                      <p className="quick-chat-thinking">
                        {activeRun.progress ?? t('chat.thread.thinking')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <form
            className="quick-chat-composer"
            onSubmit={(event) => {
              event.preventDefault()
              void handleSend()
            }}
          >
            <textarea
              ref={inputRef}
              className="quick-chat-input"
              rows={1}
              spellCheck={false}
              value={draft}
              placeholder={t('chat.quick.placeholder', { name: appearance.displayName })}
              aria-label={t('chat.quick.placeholder', { name: appearance.displayName })}
              onChange={(event) => {
                setDraft(event.target.value)
                adjustHeight(event.target)
              }}
              onKeyDown={onInputKeyDown}
            />
            {running ? (
              <IconButton
                className="quick-chat-send"
                data-stop="true"
                data-state={stopping ? 'stopping' : undefined}
                label={stopping ? t('composer.stopping') : t('chat.quick.stop')}
                icon="stop"
                iconSize={14}
                hintSide="top"
                disabled={stopping}
                onClick={() => void handleStop()}
              />
            ) : (
              <button
                type="submit"
                className="quick-chat-send"
                disabled={draft.trim().length === 0 || sending}
                aria-label={t('chat.quick.send')}
              >
                <Icon name="arrowUp" size={14} />
              </button>
            )}
          </form>
        </>
      )}
    </aside>
  )

  if (narrow) {
    return (
      <div ref={overlayRef} className="quick-chat-overlay">
        <div className="quick-chat-scrim" aria-hidden="true" onClick={onClose} />
        {pane}
      </div>
    )
  }

  return pane
}
