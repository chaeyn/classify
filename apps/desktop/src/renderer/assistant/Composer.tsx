import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import {
  MESSAGE_COMMENTS_MAX,
  type ReplySuggestion,
  type SuggestionEvent,
} from '@chaeyn/classify-protocol'
import type { CommentRef } from '../../shared/assistant'
import type { TeamMemberName } from '../../shared/teamRouting'
import { limitLabel, type MediaUploadApi } from '../../shared/media-upload'
import {
  attachLimitOf,
  electronFilePath,
  fileToAttachment,
  revokePending,
  toPendingFile,
  uploadSourceOf,
  type PendingFile,
  type UploadedFile,
  type UploadState,
} from './attachmentModel'
import { AttachmentList } from './Attachments'
import { ComposerCommentChips } from './CommentChips'
import { composerActivity } from './composerActivity'
import { composerAttachments } from './composerAttachments'
import { composerComments } from './composerComments'
import { composerDrafts } from './composerDrafts'
import {
  applyMentionHighlights,
  mentionHighlights,
  nextMentionHighlightOwner,
  supportsMentionHighlights,
} from './composerHighlight'
import { botAppearanceStore } from './botAppearance'
import { applyComposerTextEdit, continueComposerList } from './composerListContinue'
import { fit, matchesPrefix } from './composerSuggestion'
import { hasBlockingOverlay, isImeComposing, isPlainEscape } from './escapeStop'
import {
  classifyKoreanText,
  offerComposerSend,
  sendLatencyEnabled,
  type ComposerLatencyScope,
  type InputSource,
} from './sendLatency'
import {
  filterMentionMembers,
  findMentionTrigger,
  formatMentionToken,
  formatTeamMentionToken,
  mentionCaretStep,
  mentionDeletion,
  mentionOptionId,
  mentionRanges,
  mentionWordDeletion,
  mentionWordStep,
  snapCaretOutOfMention,
  tokenizeTeamMentions,
} from './teamMentions'
import { Icon } from './icons'
import { MentionText } from './MentionText'
import { MentionPicker, type MentionOption } from './MentionPicker'
import { useT } from '../i18n'
import { IconButton } from './ui'
import {
  applyTranscriptFinal,
  applyTranscriptPartial,
  beginTranscript,
  cancelTranscript,
  rebaseTranscriptSession,
  type TextSelection,
  type TranscriptEdit,
  type TranscriptSession,
} from '../voice/transcriptEdit'
import { VoiceButton } from '../voice/VoiceButton'
import type { VoiceInputDeps } from '../voice/voiceInput'

export type ComposerHandle = {
  addFiles(files: File[]): void
  addComment(comment: CommentRef): void
  commentCount(): number
  cancelIntent(): void
  focus(): void
  setText(text: string): void
}

export type ComposerIntent =
  | { kind: 'reply'; id: string; sender: string; quote: string }
  | { kind: 'edit'; id: string; text: string; comments?: CommentRef[] }

export type ComposerUploads = {
  upload: MediaUploadApi['upload']
  cancelUpload(upload: string): void
}

type Props = {
  ref?: Ref<ComposerHandle>
  placeholder: string
  compact?: boolean
  running: boolean
  stopping?: boolean
  stopOnEscape?: boolean
  runningSendLabel?: string
  disabled: boolean
  leading?: ReactNode
  callBar?: ReactNode
  trailing?: ReactNode
  notice?: string | null
  uploads?: ComposerUploads | null
  onSend(text: string, files: UploadedFile[], comments?: CommentRef[]): void
  onAbort(): void
  intent?: ComposerIntent | null
  onCancelIntent?(): void
  onEditLast?(): void
  draftKey?: string | null
  commentsEnabled?: boolean
  onRevealComment?(comment: CommentRef): void
  mentionMembers?: readonly TeamMemberName[]
  mentionTeams?: readonly MentionOption[]
  voice?: VoiceInputDeps | null
  suggestion?: ReplySuggestion | null
  onSuggestionMark?(event: SuggestionEvent, suggestion: ReplySuggestion): void
  onEmptyChange?(empty: boolean): void
  latencyScope?: ComposerLatencyScope
}

const NO_MENTIONS: readonly TeamMemberName[] = []

function isWordModifier(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  if (event.metaKey) return false
  return window.classify?.platform === 'darwin'
    ? event.altKey && !event.ctrlKey
    : event.ctrlKey && !event.altKey
}

export function Composer({
  ref,
  placeholder,
  compact = false,
  running,
  stopping = false,
  stopOnEscape = !compact,
  runningSendLabel,
  disabled,
  leading,
  callBar,
  trailing,
  notice,
  uploads = null,
  onSend,
  onAbort,
  intent = null,
  onCancelIntent,
  onEditLast,
  draftKey = null,
  commentsEnabled = false,
  onRevealComment,
  mentionMembers,
  mentionTeams,
  voice = null,
  suggestion = null,
  onSuggestionMark,
  onEmptyChange,
  latencyScope,
}: Props) {
  const t = useT()
  const mentionListId = useId()
  const suggestionDescriptionId = useId()
  const storedDraft = () => (draftKey ? composerDrafts.get(draftKey) : '')
  const latencyOn = latencyScope !== undefined && sendLatencyEnabled()
  const latency = useRef({
    lastKoreanInputAt: null as number | null,
    source: 'other' as InputSource,
    composing: false,
    compositionBase: null as string | null,
    value: storedDraft(),
    nextSource: null as InputSource | null,
    excluded: false,
  })
  const resetLatency = (value: string, source: InputSource = 'other') => {
    if (!latencyOn) return
    latency.current.lastKoreanInputAt = null
    latency.current.source = source
    latency.current.composing = false
    latency.current.compositionBase = null
    latency.current.value = value
    latency.current.nextSource = null
    latency.current.excluded = false
  }
  const trackProgrammatic = (next: string, source: InputSource, excluded = false) => {
    if (!latencyOn) return
    latency.current.value = next
    latency.current.source = source
    latency.current.lastKoreanInputAt = null
    latency.current.composing = false
    latency.current.compositionBase = null
    latency.current.nextSource = null
    latency.current.excluded = excluded
  }
  const trackChange = (next: string) => {
    if (!latencyOn) return
    const current = latency.current
    const previous = current.value
    const forced = current.nextSource
    current.nextSource = null
    current.value = next
    if (forced !== null) {
      current.source = forced
      current.lastKoreanInputAt = null
      if (forced === 'paste' || forced === 'suggestion') current.excluded = false
      return
    }
    if (current.composing) {
      current.source = 'typed'
      return
    }
    if (next.length > previous.length) {
      const inserted = next.startsWith(previous) ? next.slice(previous.length) : next
      current.source = 'typed'
      current.excluded = false
      if (/[\uAC00-\uD7A3]/u.test(inserted)) {
        current.lastKoreanInputAt = performance.now()
      } else if (!/[\uAC00-\uD7A3]/u.test(next)) {
        current.lastKoreanInputAt = null
      }
      return
    }
    if (next !== previous) {
      current.source = 'other'
      current.lastKoreanInputAt = null
    }
  }
  const trackCompositionEnd = (next: string) => {
    if (!latencyOn) return
    const current = latency.current
    const previous = current.value
    const base = current.compositionBase
    current.composing = false
    current.compositionBase = null
    current.nextSource = null
    current.value = next
    if (next.length < (base ?? previous).length) {
      current.source = 'other'
      current.lastKoreanInputAt = null
      return
    }
    const reference = base ?? previous
    if (next === reference) return
    const inserted = next.startsWith(reference) ? next.slice(reference.length) : next
    if (/[\uAC00-\uD7A3]/u.test(inserted)) {
      current.source = 'typed'
      current.lastKoreanInputAt = performance.now()
      current.excluded = false
    }
  }
  const [text, setLocalText] = useState(storedDraft)
  const [seenDraftKey, setSeenDraftKey] = useState(draftKey)
  const [pending, setPending] = useState<PendingFile[]>(() =>
    draftKey ? composerAttachments.get(draftKey) : [],
  )
  const [comments, setComments] = useState<CommentRef[]>(() =>
    draftKey ? composerComments.get(draftKey) : [],
  )
  const commentsRef = useRef(comments)
  useLayoutEffect(() => {
    commentsRef.current = comments
  }, [comments])
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null)
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [fill, setFill] = useState(0)
  const [seenMentionKey, setSeenMentionKey] = useState<string | null>(null)
  const [activeMention, setActiveMention] = useState(0)
  const [voiceActive, setVoiceActive] = useState(false)
  const [composing, setComposing] = useState(false)
  const [suggestionFitted, setSuggestionFitted] = useState<string | null>(null)
  const suggestionId = suggestion?.id ?? null
  const [seenSuggestionId, setSeenSuggestionId] = useState<string | null>(suggestionId)
  const [dismissedSuggestionId, setDismissedSuggestionId] = useState<string | null>(null)
  const [filledSuggestionId, setFilledSuggestionId] = useState<string | null>(null)
  const [hiddenSuggestionId, setHiddenSuggestionId] = useState<string | null>(null)
  if (suggestionId !== seenSuggestionId) {
    setSeenSuggestionId(suggestionId)
    setDismissedSuggestionId(null)
    setFilledSuggestionId(null)
    setHiddenSuggestionId(null)
  }
  if (draftKey !== seenDraftKey) {
    setSeenDraftKey(draftKey)
    setLocalText(storedDraft())
    setPending(draftKey ? composerAttachments.get(draftKey) : [])
    setComments(draftKey ? composerComments.get(draftKey) : [])
    setSelection(null)
    setDismissedKey(null)
    setSeenMentionKey(null)
    setActiveMention(0)
    setComposing(false)
  }
  useEffect(() => {
    resetLatency(storedDraft())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey])
  useEffect(() => {
    composerActivity.set(text.trim().length > 0)
  }, [text])
  useEffect(() => () => composerActivity.set(false), [])
  useEffect(
    () => () => {
      if (latencyOn) offerComposerSend(null)
    },
    [latencyOn],
  )
  const editing = intent?.kind === 'edit'
  const setText = (next: string) => {
    setLocalText(next)
    if (draftKey && !editing) composerDrafts.set(draftKey, next)
  }
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const transcriptSession = useRef<TranscriptSession | null>(null)
  const writingTranscript = useRef(false)
  const highlightRef = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const measureCanvas = useRef<HTMLCanvasElement | null>(null)
  const markedRef = useRef<Set<string>>(new Set())
  const onSuggestionMarkRef = useRef(onSuggestionMark)
  const onEmptyChangeRef = useRef(onEmptyChange)
  useEffect(() => {
    onSuggestionMarkRef.current = onSuggestionMark
  }, [onSuggestionMark])
  useEffect(() => {
    onEmptyChangeRef.current = onEmptyChange
  }, [onEmptyChange])

  const hasMemberPicker = Boolean(mentionMembers && mentionMembers.length > 0)
  const hasTeamPicker = Boolean(mentionTeams && mentionTeams.length > 0)
  const hasMentionPicker = hasMemberPicker || hasTeamPicker
  const rawMentionTrigger =
    hasMentionPicker && selection ? findMentionTrigger(text, selection.start, selection.end) : null
  const mentionTrigger =
    rawMentionTrigger && (rawMentionTrigger.target === 'agent' ? hasMemberPicker : hasTeamPicker)
      ? rawMentionTrigger
      : null
  const mentionDismissKey = mentionTrigger
    ? `${mentionTrigger.marker}:${String(mentionTrigger.start)}`
    : null
  const dismissed = mentionDismissKey !== null && dismissedKey === mentionDismissKey
  if (dismissedKey !== null && !dismissed) setDismissedKey(null)
  const mentionOptions: readonly MentionOption[] | undefined = mentionTrigger
    ? mentionTrigger.target === 'team'
      ? mentionTeams
      : mentionMembers
    : undefined
  const mentionCandidates =
    mentionTrigger && !dismissed && mentionOptions
      ? filterMentionMembers(mentionOptions, mentionTrigger.query)
      : []
  const mentionOpen = mentionCandidates.length > 0
  const mentionTriggerKey = mentionTrigger
    ? `${mentionTrigger.marker}:${String(mentionTrigger.start)}:${mentionTrigger.query}`
    : null
  if (mentionTriggerKey !== seenMentionKey) {
    setSeenMentionKey(mentionTriggerKey)
    setActiveMention(0)
  }
  const activeMentionIndex = mentionOpen ? Math.min(activeMention, mentionCandidates.length - 1) : 0
  const activeMentionMember = mentionOpen ? mentionCandidates[activeMentionIndex] : undefined
  const activeMentionId = activeMentionMember
    ? mentionOptionId(mentionListId, activeMentionMember.id)
    : undefined
  const showMentionColor = hasMentionPicker
  const members = mentionMembers ?? NO_MENTIONS
  const teams = mentionTeams ?? NO_MENTIONS
  const appearances = useSyncExternalStore(
    botAppearanceStore.subscribe,
    botAppearanceStore.getMap,
    botAppearanceStore.getMap,
  )
  const [highlightOwner] = useState(nextMentionHighlightOwner)
  const canHighlightMentions = supportsMentionHighlights()

  const syncHighlight = () => {
    const element = input.current
    const highlight = highlightRef.current
    if (!element || !highlight) return
    highlight.scrollTop = element.scrollTop
    const gutter = element.offsetWidth - element.clientWidth
    highlight.style.paddingRight = `calc(var(--space-2) + ${gutter}px)`
  }

  useEffect(() => {
    syncHighlight()
  }, [text, showMentionColor])

  const rangesIn = (value: string) =>
    hasMentionPicker ? mentionRanges(tokenizeTeamMentions(value, members, teams)) : []

  const syncSelection = (element: HTMLTextAreaElement) => {
    let start = element.selectionStart ?? element.value.length
    let end = element.selectionEnd ?? start
    if (hasMentionPicker && start === end) {
      const snapped = snapCaretOutOfMention(rangesIn(element.value), start)
      if (snapped !== start) {
        element.setSelectionRange(snapped, snapped)
        start = snapped
        end = snapped
      }
    }
    setSelection((current) =>
      current && current.start === start && current.end === end ? current : { start, end },
    )
  }

  useEffect(() => {
    const element = input.current
    if (!element || !suggestion) {
      setSuggestionFitted(null)
      return
    }
    const compute = () => {
      const style = window.getComputedStyle(element)
      const padLeft = Number.parseFloat(style.paddingLeft) || 0
      const padRight = Number.parseFloat(style.paddingRight) || 0
      const contentWidth =
        element.clientWidth > 0
          ? Math.max(0, element.clientWidth - padLeft - padRight)
          : Number.POSITIVE_INFINITY
      let measure = (value: string) => value.length * 7
      if (Number.isFinite(contentWidth)) {
        const canvas = measureCanvas.current ?? document.createElement('canvas')
        measureCanvas.current = canvas
        const context = canvas.getContext('2d')
        if (context) {
          context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
          if ('letterSpacing' in context) {
            ;(context as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing =
              style.letterSpacing
          }
          measure = (value) => context.measureText(value).width
        }
      }
      const typed = matchesPrefix(suggestion.text, text) ? text : ''
      const next = fit(suggestion.text, suggestion.cuts, typed, contentWidth, measure)
      setSuggestionFitted((current) => (current === next ? current : next))
    }
    compute()
    let live = true
    if (typeof document.fonts?.ready?.then === 'function') {
      void document.fonts.ready.then(() => {
        if (live) compute()
      })
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(compute)
    if (observer) {
      observer.observe(element)
      const pane = element.closest('.workspace-pane-body')
      if (pane) observer.observe(pane)
    }
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(compute)
    mutations?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['lang', 'style', 'class', 'data-theme'],
    })
    window.addEventListener('resize', compute)
    return () => {
      live = false
      observer?.disconnect()
      mutations?.disconnect()
      window.removeEventListener('resize', compute)
    }
  }, [suggestion, text])

  const suggestionDismissed = suggestionId !== null && dismissedSuggestionId === suggestionId
  const suggestionFilled = suggestionId !== null && filledSuggestionId === suggestionId
  const suggestionHidden = suggestionId !== null && hiddenSuggestionId === suggestionId
  const caretAtEnd =
    selection === null || (selection.start === selection.end && selection.end === text.length)
  const ghostRest =
    suggestion !== null && suggestionFitted !== null && matchesPrefix(suggestionFitted, text)
      ? suggestionFitted.slice(text.length)
      : null
  const ghostVisible =
    suggestion !== null &&
    suggestionFitted !== null &&
    ghostRest !== null &&
    ghostRest.length > 0 &&
    caretAtEnd &&
    !composing &&
    !suggestionDismissed &&
    !suggestionFilled &&
    !suggestionHidden

  useEffect(() => {
    syncHighlight()
  }, [ghostVisible])

  useLayoutEffect(() => {
    if (!canHighlightMentions || ghostVisible || !showMentionColor) return
    const node = highlightRef.current?.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE) return
    return applyMentionHighlights(
      highlightOwner,
      node as Text,
      mentionHighlights(text, members, teams, appearances),
    )
  }, [
    canHighlightMentions,
    ghostVisible,
    showMentionColor,
    text,
    members,
    teams,
    appearances,
    highlightOwner,
  ])

  const reportSuggestion = (event: SuggestionEvent, current: ReplySuggestion) => {
    const key = `${current.id}:${event}`
    if (markedRef.current.has(key)) return
    markedRef.current.add(key)
    onSuggestionMarkRef.current?.(event, current)
  }

  useEffect(() => {
    if (!ghostVisible || !suggestion) return
    reportSuggestion('shown', suggestion)
    // eslint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies
  }, [ghostVisible, suggestion])

  const acceptSuggestion = () => {
    const element = input.current
    if (!element || !suggestion || suggestionFitted === null || ghostRest === null) return
    const rest = suggestionFitted.slice(text.length)
    if (latencyOn) latency.current.nextSource = 'suggestion'
    applyComposerTextEdit(element, {
      start: text.length,
      end: text.length,
      text: rest,
    })
    const next = element.value
    if (latencyOn) trackProgrammatic(next, 'suggestion')
    setText(next)
    element.setSelectionRange(next.length, next.length)
    setSelection({ start: next.length, end: next.length })
    setFilledSuggestionId(suggestion.id)
    reportSuggestion('used', suggestion)
    resize()
  }

  const dismissSuggestion = () => {
    if (!suggestion || !ghostVisible) return
    setDismissedSuggestionId(suggestion.id)
    reportSuggestion('dismissed', suggestion)
  }

  const composerEmpty =
    text.length === 0 &&
    pending.length === 0 &&
    comments.length === 0 &&
    intent === null &&
    !voiceActive
  useEffect(() => {
    onEmptyChangeRef.current?.(composerEmpty)
  }, [composerEmpty])

  const pickMention = (member: TeamMemberName) => {
    if (!mentionTrigger) return
    const token =
      mentionTrigger.target === 'team'
        ? formatTeamMentionToken(member, teams)
        : formatMentionToken(member, members)
    const inserted = `${token} `
    const edit = { start: mentionTrigger.start, end: mentionTrigger.end, text: inserted }
    const element = input.current
    const nextCursor = edit.start + inserted.length
    if (latencyOn) latency.current.nextSource = 'other'
    if (element) {
      applyComposerTextEdit(element, edit)
      if (latencyOn) trackProgrammatic(element.value, 'other')
      setText(element.value)
      element.focus({ preventScroll: true })
      element.setSelectionRange(nextCursor, nextCursor)
      resize()
    } else {
      const next = text.slice(0, edit.start) + inserted + text.slice(edit.end)
      if (latencyOn) trackProgrammatic(next, 'other')
      setText(next)
    }
    setSelection({ start: nextCursor, end: nextCursor })
    setDismissedKey(`${mentionTrigger.marker}:${String(mentionTrigger.start)}`)
    setActiveMention(0)
  }

  const selectionOf = (element: HTMLTextAreaElement): TextSelection => {
    const start = element.selectionStart ?? element.value.length
    const end = element.selectionEnd ?? start
    return { start, end }
  }

  const applyVoiceEdit = (
    edit: TranscriptEdit | null,
    next: TextSelection,
    session: TranscriptSession | null,
  ) => {
    const element = input.current
    if (!element) return
    transcriptSession.current = session
    if (edit) {
      if (latencyOn) {
        latency.current.nextSource = 'other'
        latency.current.excluded = true
      }
      writingTranscript.current = true
      try {
        applyComposerTextEdit(element, edit)
      } finally {
        writingTranscript.current = false
      }
      if (latencyOn) trackProgrammatic(element.value, 'other', true)
      setText(element.value)
    }
    element.focus({ preventScroll: true })
    element.setSelectionRange(next.start, next.end)
    setSelection({ start: next.start, end: next.end })
    resize()
  }

  const onVoicePartial = (partial: string) => {
    const element = input.current
    if (!element) return
    const value = element.value
    const session = transcriptSession.current ?? beginTranscript(value, selectionOf(element))
    const result = applyTranscriptPartial(value, session, partial, selectionOf(element))
    applyVoiceEdit(result.edit, result.selection, result.session)
  }

  const onVoiceTranscript = (transcript: string) => {
    const element = input.current
    if (!element) return
    const value = element.value
    const session = transcriptSession.current ?? beginTranscript(value, selectionOf(element))
    const result = applyTranscriptFinal(value, session, transcript)
    applyVoiceEdit(result.edit, result.selection, null)
  }

  const onVoiceInterimClear = () => {
    const element = input.current
    const session = transcriptSession.current
    transcriptSession.current = null
    if (!element || !session) return
    const result = cancelTranscript(element.value, session)
    applyVoiceEdit(result.edit, result.selection, null)
  }

  const onVoiceActiveChange = (active: boolean) => {
    if (active) {
      if (!transcriptSession.current) {
        const element = input.current
        const value = element?.value ?? text
        const captured = element ? selectionOf(element) : selection
        transcriptSession.current = beginTranscript(value, captured)
      }
    } else {
      transcriptSession.current = null
    }
    setVoiceActive(active)
  }

  const focusAtEnd = () => {
    const element = input.current
    if (!element) return
    element.focus({ preventScroll: true })
    element.setSelectionRange(element.value.length, element.value.length)
  }

  const setUpload = (id: string, upload: UploadState) =>
    setPending((current) =>
      current.map((item) =>
        item.id === id && item.upload.kind === 'uploading' ? { ...item, upload } : item,
      ),
    )

  const startUpload = async (item: PendingFile, via: ComposerUploads) => {
    const result = await uploadSourceOf(item).then(
      (source) =>
        via.upload({ upload: item.id, source }, ({ sent, total }) =>
          setUpload(item.id, { kind: 'uploading', sent, total }),
        ),
      (error: unknown) => ({ ok: false as const, error: String(error) }),
    )
    setUpload(
      item.id,
      result.ok
        ? { kind: 'ready', attachment: result.attachment }
        : { kind: 'failed', error: result.error },
    )
  }

  const addFiles = (incoming: File[]) => {
    if (!incoming.length || !uploads) return
    const tooLarge = new Map<number, string[]>()
    const accepted: PendingFile[] = []
    for (const file of incoming) {
      const localPath = electronFilePath(file)
      const limit = attachLimitOf(localPath)
      if (file.size <= limit) accepted.push(toPendingFile(file, localPath))
      else tooLarge.set(limit, [...(tooLarge.get(limit) ?? []), file.name])
    }
    setError(
      tooLarge.size
        ? [...tooLarge]
            .map(([limit, names]) =>
              t('composer.tooLarge', {
                count: names.length,
                names: names.join(', '),
                limit: limitLabel(limit),
              }),
            )
            .join(' ')
        : null,
    )
    if (accepted.length) {
      setPending((current) => [...current, ...accepted])
      for (const item of accepted) void startUpload(item, uploads)
    }
    focusAtEnd()
  }

  const pendingRef = useRef(pending)
  useEffect(() => {
    pendingRef.current = pending
    if (draftKey) composerAttachments.set(draftKey, pending)
  }, [pending, draftKey])
  useEffect(() => {
    if (draftKey && !editing) composerComments.set(draftKey, comments)
  }, [comments, draftKey, editing])
  useEffect(() => {
    if (!uploads || !pendingRef.current.some((item) => item.upload.kind === 'uploading')) return
    const restarted = pendingRef.current.map((item) =>
      item.upload.kind === 'uploading'
        ? {
            ...item,
            id: crypto.randomUUID(),
            upload: { kind: 'uploading' as const, sent: 0, total: item.file.size },
          }
        : item,
    )
    setPending(restarted)
    for (const item of restarted)
      if (item.upload.kind === 'uploading') void startUpload(item, uploads)
  }, [draftKey, uploads])
  useEffect(
    () => () => {
      for (const item of pendingRef.current) {
        if (item.upload.kind === 'uploading') uploads?.cancelUpload(item.id)
      }
    },
    [uploads, draftKey],
  )

  const resize = () => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
    syncHighlight()
  }

  useLayoutEffect(() => {
    const element = input.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let width = element.offsetWidth
    let height = element.clientHeight
    const observer = new ResizeObserver(() => {
      const widthChanged = width !== element.offsetWidth
      width = element.offsetWidth
      if (widthChanged) resize()
      if (
        (widthChanged || height > element.clientHeight) &&
        document.activeElement === element &&
        element.selectionStart === element.value.length
      ) {
        element.scrollTop = element.scrollHeight
      }
      height = element.clientHeight
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const cancelIntent = () => {
    if (intent?.kind === 'edit') {
      resetLatency(storedDraft())
      setLocalText(storedDraft())
      setComments(draftKey ? composerComments.get(draftKey) : [])
      window.requestAnimationFrame(resize)
    }
    onCancelIntent?.()
    input.current?.focus()
  }

  const addComment = (comment: CommentRef) => {
    if (!commentsEnabled) return
    setComments((current) => {
      const index = current.findIndex(
        (item) =>
          item.source === comment.source &&
          item.quote === comment.quote &&
          item.occurrence === comment.occurrence,
      )
      if (index >= 0) {
        const existing = current[index]
        const next = current.slice()
        next[index] = {
          source: comment.source,
          quote: comment.quote,
          occurrence: comment.occurrence,
          sender: comment.sender ?? existing?.sender ?? null,
          ...(comment.comment ? { comment: comment.comment } : {}),
        }
        return next
      }
      if (current.length >= MESSAGE_COMMENTS_MAX) return current
      return [...current, comment]
    })
  }

  const saveComment = (index: number, value: string) => {
    setComments((current) => {
      const existing = current[index]
      if (!existing) return current
      const next = current.slice()
      next[index] = {
        source: existing.source,
        quote: existing.quote,
        occurrence: existing.occurrence,
        sender: existing.sender,
        ...(value ? { comment: value } : {}),
      }
      return next
    })
  }

  const removeComment = (index: number) => {
    setComments((current) => current.filter((_, at) => at !== index))
  }

  useImperativeHandle(ref, () => ({
    addFiles,
    addComment,
    commentCount: () => commentsRef.current.length,
    cancelIntent,
    focus: () => input.current?.focus(),
    setText: (next: string) => {
      const current = input.current?.value ?? text
      const merged = current.trim() ? `${current}\n\n${next}` : next
      if (latencyOn) trackProgrammatic(merged, 'other')
      setText(merged)
      setFill((count) => count + 1)
    },
  }))

  useEffect(() => {
    resize()
  }, [draftKey])

  useEffect(() => {
    if (fill === 0) return
    const element = input.current
    if (!element) return
    element.focus({ preventScroll: true })
    element.setSelectionRange(element.value.length, element.value.length)
    resize()
  }, [fill])

  const intentKey = intent ? `${intent.kind}:${intent.id}` : null
  const [seenIntent, setSeenIntent] = useState(intentKey)
  if (intentKey !== seenIntent) {
    setSeenIntent(intentKey)
    if (intent?.kind === 'edit') {
      setText(intent.text)
      setComments(intent.comments ?? [])
    }
  }
  useEffect(() => {
    if (intent?.kind === 'edit') resetLatency(intent.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intentKey])
  useEffect(() => {
    const element = input.current
    if (!intentKey || !element) return
    element.focus()
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
    element.setSelectionRange(element.value.length, element.value.length)
  }, [intentKey])

  const uploading = pending.some((item) => item.upload.kind === 'uploading')
  const failed = pending.flatMap((item) =>
    item.upload.kind === 'failed' ? [item.upload.error] : [],
  )
  const ready = pending.flatMap((item) =>
    item.upload.kind === 'ready' ? [{ file: item.file, attachment: item.upload.attachment }] : [],
  )
  const activeComments = commentsEnabled ? comments : []
  const hasCommentText = activeComments.some((item) => item.comment?.trim())
  const canSend =
    !disabled &&
    ready.length === pending.length &&
    (text.trim().length > 0 || pending.length > 0 || hasCommentText)

  const clearPending = () => {
    for (const item of pending) revokePending(item)
    setPending([])
  }

  const send = () => {
    if (!canSend) return
    if (latencyOn && latencyScope !== undefined) {
      const trimmed = text.trim()
      const textKind = classifyKoreanText(trimmed)
      const eligible =
        !editing &&
        intent === null &&
        pending.length === 0 &&
        ready.length === 0 &&
        activeComments.length === 0 &&
        !voiceActive &&
        !latency.current.excluded &&
        !running &&
        !stopping &&
        trimmed.length > 0 &&
        !trimmed.startsWith('/') &&
        textKind !== null
      offerComposerSend(
        eligible && textKind !== null
          ? {
              textKind,
              source: latency.current.source,
              inputAt:
                latency.current.source === 'typed' ? latency.current.lastKoreanInputAt : null,
              acceptedAt: performance.now(),
              scope: latencyScope,
            }
          : null,
      )
    }
    if (editing || activeComments.length > 0) onSend(text.trim(), ready, activeComments)
    else onSend(text.trim(), ready)
    if (editing) {
      setLocalText(storedDraft())
      resetLatency(storedDraft())
      setComments(draftKey ? composerComments.get(draftKey) : [])
    } else {
      setText('')
      resetLatency('')
      setComments([])
      if (draftKey) composerComments.set(draftKey, [])
    }
    setSelection(null)
    setDismissedKey(null)
    setActiveMention(0)
    clearPending()
    setError(null)
    window.requestAnimationFrame(resize)
  }

  const onMentionKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!hasMentionPicker) return false
    const element = event.currentTarget
    const { selectionStart, selectionEnd, value } = element
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    const word = isWordModifier(event)
    if (event.key === 'Backspace' || event.key === 'Delete') {
      const direction = event.key === 'Backspace' ? 'backward' : 'forward'
      const edit =
        plain || selectionStart !== selectionEnd
          ? mentionDeletion(value, rangesIn(value), event.key, selectionStart, selectionEnd)
          : word
            ? mentionWordDeletion(value, rangesIn(value), direction, selectionStart)
            : null
      if (!edit) return false
      event.preventDefault()
      applyComposerTextEdit(element, edit)
      if (latencyOn) trackProgrammatic(element.value, 'other')
      setText(element.value)
      syncSelection(element)
      resize()
      return true
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false
    const direction = event.key === 'ArrowLeft' ? 'backward' : 'forward'
    if (word && event.shiftKey) {
      const backward = element.selectionDirection === 'backward'
      const anchor = backward ? selectionEnd : selectionStart
      const focus = backward ? selectionStart : selectionEnd
      const target = mentionWordStep(value, rangesIn(value), direction, focus)
      if (target === null) return false
      event.preventDefault()
      element.setSelectionRange(
        Math.min(anchor, target),
        Math.max(anchor, target),
        target < anchor ? 'backward' : 'forward',
      )
      syncSelection(element)
      return true
    }
    if (event.shiftKey || selectionStart !== selectionEnd) return false
    const caret = plain
      ? mentionCaretStep(rangesIn(value), event.key, selectionStart)
      : word
        ? mentionWordStep(value, rangesIn(value), direction, selectionStart)
        : null
    if (caret === null) return false
    event.preventDefault()
    element.setSelectionRange(caret, caret)
    syncSelection(element)
    return true
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event.nativeEvent)) return
    if (isPlainEscape(event)) {
      if (hasBlockingOverlay(event.currentTarget.ownerDocument)) return
      if (mentionOpen) {
        event.preventDefault()
        if (mentionTrigger) {
          setDismissedKey(`${mentionTrigger.marker}:${String(mentionTrigger.start)}`)
        }
        return
      }
      if (ghostVisible) {
        event.preventDefault()
        dismissSuggestion()
        return
      }
      if (intent) {
        event.preventDefault()
        cancelIntent()
        return
      }
      if (stopOnEscape && running) {
        event.preventDefault()
        if (!stopping && !event.repeat) onAbort()
      }
      return
    }
    if (onMentionKey(event)) return
    if (mentionOpen && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveMention((current) => (current + 1) % mentionCandidates.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveMention(
          (current) => (current - 1 + mentionCandidates.length) % mentionCandidates.length,
        )
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
        event.preventDefault()
        if (activeMentionMember) pickMention(activeMentionMember)
        return
      }
    }
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      ghostVisible
    ) {
      event.preventDefault()
      acceptSuggestion()
      return
    }
    if (event.key === 'ArrowUp' && !intent && text === '' && pending.length === 0 && onEditLast) {
      event.preventDefault()
      if (ghostVisible && suggestion) setHiddenSuggestionId(suggestion.id)
      onEditLast()
      return
    }
    if (event.key === 'Enter' && event.shiftKey) {
      const element = event.currentTarget
      const edit = continueComposerList(element.value, element.selectionStart, element.selectionEnd)
      if (!edit) return
      event.preventDefault()
      applyComposerTextEdit(element, edit)
      if (latencyOn) latency.current.value = element.value
      setText(element.value)
      resize()
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    send()
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files)
    if (latencyOn && typeof event.clipboardData.getData === 'function') {
      const plain = event.clipboardData.getData('text/plain')
      if (plain.length > 0) latency.current.nextSource = 'paste'
    }
    if (!pasted.length || !uploads) return
    event.preventDefault()
    addFiles(pasted)
  }

  const attachments = pending.map((item) =>
    fileToAttachment(item.file, item.previewUrl, item.localPath),
  )
  const alertLines = error
    ? [error]
    : failed.length
      ? [...new Set(failed), t('composer.upload.removeFailed')]
      : notice
        ? [notice]
        : []

  const removePending = (index: number) => {
    const victim = pending[index]
    if (!victim) return
    revokePending(victim)
    if (victim.upload.kind === 'uploading') uploads?.cancelUpload(victim.id)
    setPending((current) => current.filter((item) => item.id !== victim.id))
  }

  return (
    <form
      className="composer"
      data-compact={compact || undefined}
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      {alertLines.length > 0 && (
        <p className="composer-error" role="alert">
          {alertLines.map((line) => (
            <span key={line} className="composer-error-line">
              {line}
            </span>
          ))}
        </p>
      )}
      {uploading && (
        <p className="composer-hint" role="status">
          {t('composer.upload.waiting')}
        </p>
      )}
      <div className="composer-bar-shell">
        {mentionOpen && mentionTrigger && (
          <MentionPicker
            id={mentionListId}
            target={mentionTrigger.target}
            options={mentionCandidates}
            activeIndex={activeMentionIndex}
            onHover={setActiveMention}
            onSelect={pickMention}
          />
        )}
        <div className="composer-bar">
          {callBar}
          {intent && (
            <div
              className="composer-context"
              data-kind={intent.kind}
              role="status"
              aria-label={
                intent.kind === 'reply'
                  ? t('composer.replyingTo', { name: intent.sender })
                  : t('composer.editingMessage')
              }
            >
              {intent.kind === 'reply' ? (
                <span className="composer-context-text">
                  <span className="composer-context-label">
                    {t('composer.replyingTo', { name: intent.sender })}
                  </span>
                  <span className="composer-context-quote">{intent.quote}</span>
                </span>
              ) : (
                <>
                  <Icon name="edit" size={12} />
                  <span className="composer-context-text">{t('composer.editingMessage')}</span>
                </>
              )}
              <IconButton
                label={
                  intent.kind === 'reply' ? t('composer.cancelReply') : t('composer.cancelEdit')
                }
                icon="close"
                iconSize={12}
                size="sm"
                onClick={cancelIntent}
              />
            </div>
          )}
          {(pending.length > 0 || (commentsEnabled && comments.length > 0)) && (
            <div className="composer-attachments">
              {pending.length > 0 && (
                <AttachmentList
                  attachments={attachments}
                  uploads={pending.map((item) => item.upload)}
                  label={t('composer.filesToSend')}
                  size="sm"
                  removable
                  onRemove={removePending}
                />
              )}
              {commentsEnabled && (
                <ComposerCommentChips
                  comments={comments}
                  onSave={saveComment}
                  onRemove={removeComment}
                  onReveal={(comment) => onRevealComment?.(comment)}
                />
              )}
            </div>
          )}
          <div className="composer-field">
            {(ghostVisible || showMentionColor) && (
              <div
                ref={highlightRef}
                className={
                  ghostVisible ? 'composer-highlight composer-ghost' : 'composer-highlight'
                }
                aria-hidden="true"
              >
                {ghostVisible && suggestionFitted !== null ? (
                  <>
                    <span className="composer-ghost-typed">{text}</span>
                    <span className="composer-ghost-rest">{ghostRest}</span>
                  </>
                ) : (
                  showMentionColor && (
                    <>
                      {canHighlightMentions ? (
                        text
                      ) : (
                        <MentionText text={text} members={members} teams={teams} plain />
                      )}
                      {text.endsWith('\n') ? <br /> : null}
                    </>
                  )
                )}
              </div>
            )}
            <textarea
              ref={input}
              className={
                showMentionColor && !ghostVisible
                  ? 'composer-input is-mention-colored'
                  : 'composer-input'
              }
              rows={1}
              value={text}
              placeholder={ghostVisible ? '' : placeholder}
              spellCheck={false}
              aria-label={placeholder}
              aria-describedby={ghostVisible ? suggestionDescriptionId : undefined}
              aria-autocomplete={hasMentionPicker ? 'list' : undefined}
              aria-haspopup={hasMentionPicker ? 'listbox' : undefined}
              aria-controls={mentionOpen ? mentionListId : undefined}
              aria-activedescendant={mentionOpen ? activeMentionId : undefined}
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              onChange={(event) => {
                const next = event.target.value
                if (latencyOn) trackChange(next)
                if (transcriptSession.current && !writingTranscript.current) {
                  transcriptSession.current = rebaseTranscriptSession(
                    transcriptSession.current,
                    text,
                    next,
                  )
                }
                setText(next)
                syncSelection(event.currentTarget)
                resize()
              }}
              onCompositionStart={() => {
                setComposing(true)
                if (latencyOn) {
                  latency.current.composing = true
                  latency.current.compositionBase = latency.current.value
                }
              }}
              onCompositionEnd={(event) => {
                setComposing(false)
                const next = event.currentTarget.value
                if (latencyOn) trackCompositionEnd(next)
                if (transcriptSession.current) {
                  transcriptSession.current = rebaseTranscriptSession(
                    transcriptSession.current,
                    text,
                    next,
                  )
                }
                setText(next)
                syncSelection(event.currentTarget)
                resize()
              }}
              onScroll={syncHighlight}
              onSelect={(event) => syncSelection(event.currentTarget)}
              onClick={(event) => syncSelection(event.currentTarget)}
              onKeyUp={(event) => syncSelection(event.currentTarget)}
              onBlur={() => setSelection(null)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            {ghostVisible && (
              <span id={suggestionDescriptionId} className="sr-only">
                {t('composer.suggestion.describedAs', { text: suggestionFitted ?? '' })}
              </span>
            )}
          </div>
          <div className="composer-row">
            {uploads && (
              <>
                <IconButton
                  label={t('composer.attachFiles')}
                  icon="plus"
                  size={compact ? undefined : 'sm'}
                  iconSize={compact ? undefined : 14}
                  onClick={() => picker.current?.click()}
                />
                <input
                  ref={picker}
                  type="file"
                  multiple
                  hidden
                  data-testid="composer-file-input"
                  onChange={(event) => {
                    addFiles(Array.from(event.currentTarget.files ?? []))
                    event.currentTarget.value = ''
                  }}
                />
              </>
            )}
            {leading}
            <span className="composer-row-spacer" />
            {trailing}
            {!compact && voice && (
              <VoiceButton
                key={draftKey}
                deps={voice}
                onTranscript={onVoiceTranscript}
                onPartial={onVoicePartial}
                onInterimClear={onVoiceInterimClear}
                onActiveChange={onVoiceActiveChange}
              />
            )}
            {running && (
              <IconButton
                className="send-button"
                data-variant="stop"
                data-state={stopping ? 'stopping' : undefined}
                label={
                  stopping
                    ? t('composer.stopping')
                    : stopOnEscape
                      ? t('composer.stopShortcut')
                      : t('composer.stop')
                }
                icon="stop"
                iconSize={compact ? 14 : 18}
                hintSide="top"
                disabled={stopping}
                onClick={onAbort}
              />
            )}
            {(compact || !running || canSend) && (
              <IconButton
                type="submit"
                className="send-button"
                label={
                  uploading
                    ? t('composer.upload.waitingLabel')
                    : running
                      ? (runningSendLabel ?? t('composer.queueMessage'))
                      : intent?.kind === 'edit'
                        ? t('composer.sendEdited')
                        : t('composer.send')
                }
                icon="arrowUp"
                iconSize={14}
                disabled={!canSend}
              />
            )}
          </div>
        </div>
      </div>
    </form>
  )
}
