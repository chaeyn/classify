import type { FitAddon, Terminal } from 'ghostty-web'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TERMINAL_SCROLLBACK_LINES, type PaneActivity } from '../../../shared/pane-activity'
import { SCROLL_MAX_LINES } from '../../../shared/runs'
import type { LinkMenuAnchor } from '../../links/LinkMenu'
import { useTerminalAppearance, type TerminalAppearance } from './appearance'
import { useTerminalZoom } from './zoomContext'
import {
  findMatches,
  findStatus,
  stepMatch,
  viewportRowForLine,
  viewportYForLine,
  type FindMatch,
} from './find'
import { installTerminalHttpLinks, type TerminalLinkMenuRequest } from './httpLinkProvider'
import { showToast } from '../../assistant/toasts'
import { t } from '../../i18n'
import { copyTerminalSelection, pasteTerminalText } from './clipboardActions'
import { classifyPaste, filesToDropInput } from './dropPaste'
import { terminalDefersToApp } from '../../appShortcuts'
import { BACK_TAB, keyAction, wheelLines } from './keys'
import { newLines } from './screen-reader'
import { loadGhosttyInstance } from './ghosttyModule'
import type { TerminalDropInput } from '../../../shared/terminal-drop'
import type { TerminalOpenTrace } from './terminalOpenTiming'
import type { TerminalSession, TerminalTransport } from './transport'
import { TerminalWriteGate } from './writeGate'
import { installTerminalFrames, type TerminalFrames } from './terminalFrames'

function runtimePlatform(): string {
  if (typeof window !== 'undefined' && window.classify?.platform) return window.classify.platform
  return /Mac/.test(navigator.userAgent) ? 'darwin' : 'linux'
}

const ANNOUNCE_DELAY_MS = 500
const SCROLL_FLUSH_MS = 50
const FIT_RETRY_MS = 60
const HIDE_CURSOR = '\x1b[?25l'

function terminalOptions(appearance: TerminalAppearance, activity: PaneActivity) {
  return {
    fontSize: appearance.fontSize,
    fontFamily: appearance.fontFamily,
    theme: appearance.theme,
    scrollback: TERMINAL_SCROLLBACK_LINES[activity],
    cursorBlink: activity === 'foreground' && !appearance.reducedMotion,
    smoothScrollDuration: appearance.reducedMotion || activity !== 'foreground' ? 0 : 100,
  }
}

function visibleLines(term: Terminal): string[] {
  const buffer = term.buffer.active
  return Array.from(
    { length: term.rows },
    (_, y) => buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? '',
  )
}

function bufferLines(term: Terminal): string[] {
  const buffer = term.buffer.active
  return Array.from(
    { length: buffer.length },
    (_, y) => buffer.getLine(y)?.translateToString(true) ?? '',
  )
}

function revealMatch(term: Terminal, match: FindMatch): void {
  const scrollback = term.getScrollbackLength()
  const viewportY = viewportYForLine(scrollback, match.line)
  term.scrollToLine(viewportY)
  const row = viewportRowForLine(scrollback, term.rows, match.line, viewportY)
  term.select(match.column, row, match.length)
}

export interface TerminalFind {
  readonly open: boolean
  readonly query: string
  readonly status: string
  openFind(): void
  closeFind(): void
  setQuery(query: string): void
  findNext(): void
  findPrevious(): void
}

export interface TerminalLinkMenu {
  readonly url: string
  readonly anchor: LinkMenuAnchor
  close(): void
}

export interface GhosttyTerminal {
  readonly mount: (element: HTMLDivElement | null) => void
  readonly session: TerminalSession
  readonly announcement: string
  readonly screenReader: boolean
  readonly background: string
  readonly find: TerminalFind
  readonly linkMenu: TerminalLinkMenu | null
  readonly dropStatus: string | null
  send(data: string): void
  reconnect(): void
}

export function useGhosttyTerminal(
  transport: TerminalTransport,
  {
    screenReader,
    activity = 'foreground',
    trace,
  }: { screenReader: boolean; activity?: PaneActivity; trace?: TerminalOpenTrace },
): GhosttyTerminal {
  const [container, mount] = useState<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const gateRef = useRef<TerminalWriteGate | null>(null)
  const outputRef = useRef<(() => void) | null>(null)
  const framesRef = useRef<TerminalFrames | null>(null)
  const activityRef = useRef(activity)
  const [session, setSession] = useState<TerminalSession>({ kind: 'connecting' })
  const [outputAnnouncement, setOutputAnnouncement] = useState('')
  const [generation, setGeneration] = useState(0)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [matches, setMatches] = useState<readonly FindMatch[]>([])
  const [activeIndex, setActiveIndex] = useState(-1)
  const [linkMenuRequest, setLinkMenuRequest] = useState<TerminalLinkMenuRequest | null>(null)
  const [dropStatus, setDropStatus] = useState<string | null>(null)
  const baseAppearance = useTerminalAppearance()
  const zoom = useTerminalZoom()
  const appearance = useMemo(
    () =>
      zoom === 1
        ? baseAppearance
        : { ...baseAppearance, fontSize: Math.round(baseAppearance.fontSize * zoom * 10) / 10 },
    [baseAppearance, zoom],
  )

  const openFind = useCallback(() => setFindOpen(true), [])
  const closeLinkMenu = useCallback(() => setLinkMenuRequest(null), [])

  useEffect(() => {
    activityRef.current = activity
    gateRef.current?.setActivity(activity)
    framesRef.current?.sync()
  }, [activity])

  useEffect(() => {
    if (!container) return
    let disposed = false
    let attached = false
    const cleanups: (() => void)[] = []

    void (async () => {
      const [{ FitAddon, Terminal }, ghostty] = await Promise.all([
        import('ghostty-web'),
        loadGhosttyInstance(),
      ])
      if (disposed) return
      trace?.mark('wasmReady')
      setSession({ kind: 'connecting' })
      const term = new Terminal({
        ...terminalOptions(appearance, activityRef.current),
        ghostty,
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      const platform = runtimePlatform()
      const mac = platform === 'darwin'
      const previous = document.activeElement
      const frames = installTerminalFrames(term, {
        active: () => activityRef.current !== 'suspended',
      })
      framesRef.current = frames
      cleanups.push(() => {
        frames.dispose()
        if (framesRef.current === frames) framesRef.current = null
      })
      term.open(container)
      if (trace) {
        const paintFrame = requestAnimationFrame(() => {
          if (!disposed) trace.mark('firstPaint')
        })
        cleanups.push(() => cancelAnimationFrame(paintFrame))
      }
      term.attachCustomKeyEventHandler((event) => terminalDefersToApp(event, platform))
      if (previous instanceof HTMLElement && previous !== document.body) previous.focus()
      fit.fit()
      cleanups.push(observeFit(container, fit, () => activityRef.current !== 'suspended'))
      cleanups.push(
        installTerminalHttpLinks(term, mac, (request) => {
          setLinkMenuRequest(request)
        }),
      )
      termRef.current = term
      const gate = new TerminalWriteGate({
        write: (data) => {
          term.write(data)
          outputRef.current?.()
        },
        resync: () => setGeneration((n) => n + 1),
      })
      gate.setActivity(activityRef.current)
      gateRef.current = gate
      cleanups.push(() => {
        gate.dispose()
        if (gateRef.current === gate) gateRef.current = null
        termRef.current = null
        term.dispose()
      })
      cleanups.push(
        transport.onData((data) => {
          trace?.mark('firstByte')
          gate.push(data)
        }),
        transport.onStatus((status) => setSession({ kind: 'live', status })),
      )

      const result = await transport
        .attach(term.cols, term.rows)
        .catch((error: unknown) => ({ kind: 'error' as const, reason: String(error) }))
      if (!disposed) trace?.mark('transportAttached')
      if (disposed) {
        if (result.kind === 'live') transport.detach()
        return
      }

      if (result.kind === 'error') {
        setSession({ kind: 'error', reason: result.reason })
        return
      }
      if (result.kind === 'log') {
        term.options.disableStdin = true
        term.write((result.text || `\x1b[2m${t('runs.noOutput')}\x1b[0m`) + HIDE_CURSOR)
        term.attachCustomKeyEventHandler((event) => {
          if (keyAction(event, mac) === 'find') {
            setFindOpen(true)
            return true
          }
          return terminalDefersToApp(event, platform)
        })
        outputRef.current?.()
        setSession({ kind: 'log' })
        return
      }

      attached = true
      let scrollPending = 0
      let scrollTimer: ReturnType<typeof setTimeout> | undefined
      const flushScroll = () => {
        scrollTimer = undefined
        const lines = Math.trunc(scrollPending)
        scrollPending -= lines
        if (lines !== 0) {
          transport.scroll(Math.max(-SCROLL_MAX_LINES, Math.min(SCROLL_MAX_LINES, lines)))
        }
      }
      term.attachCustomKeyEventHandler((event) => {
        switch (keyAction(event, mac)) {
          case 'find':
            setFindOpen(true)
            return true
          case 'back-tab':
            transport.input(BACK_TAB)
            return true
          case 'copy':
            return copyTerminalSelection(term, (text) => transport.copy(text))
          case 'paste':
            return false
          case null:
            return terminalDefersToApp(event, platform)
        }
      })
      let pendingDrops = 0
      const placeInput = (
        load: () => Promise<{ input: TerminalDropInput; reason: string | null }>,
      ) => {
        pendingDrops += 1
        if (!disposed) setDropStatus(t('runs.drop.uploading'))
        void load()
          .then(async ({ input, reason }) => {
            if (reason) showToast(reason)
            if (input.paths.length === 0 && input.files.length === 0) return
            const result = await transport.placeDrop(input)
            if (disposed) return
            if (!result.ok) {
              showToast(result.reason)
              return
            }
            if (result.warning) showToast(result.warning)
            pasteTerminalText(term, result.text)
          })
          .catch(() => {
            if (!disposed) showToast(t('runs.drop.placeFailed'))
          })
          .finally(() => {
            pendingDrops -= 1
            if (pendingDrops === 0 && !disposed) setDropStatus(null)
          })
      }
      const placeFiles = (files: readonly File[]) => {
        placeInput(() =>
          filesToDropInput(files, (file) => window.classify?.localFiles?.pathForFile(file) ?? null),
        )
      }
      const placePaths = (paths: readonly string[]) => {
        placeInput(async () => ({ input: { paths, files: [] }, reason: null }))
      }
      const onPaste = (event: ClipboardEvent) => {
        const paste = classifyPaste(event.clipboardData)
        if (paste.kind === 'empty') return
        event.preventDefault()
        event.stopPropagation()
        if (paste.kind === 'text') {
          pasteTerminalText(term, paste.text)
          return
        }
        if (paste.kind === 'paths') {
          placePaths(paste.paths)
          return
        }
        placeFiles(paste.files)
      }
      const onDragOver = (event: DragEvent) => {
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      }
      const onDrop = (event: DragEvent) => {
        const paste = classifyPaste(event.dataTransfer)
        if (paste.kind !== 'files') return
        event.preventDefault()
        event.stopPropagation()
        placeFiles(paste.files)
      }
      container.addEventListener('paste', onPaste, true)
      container.addEventListener('dragover', onDragOver)
      container.addEventListener('drop', onDrop)
      term.attachCustomWheelEventHandler((event) => {
        scrollPending += wheelLines(event, term.rows)
        scrollTimer ??= setTimeout(flushScroll, SCROLL_FLUSH_MS)
        return true
      })
      const subscriptions = [
        term.onData((data) => transport.input(data)),
        term.onResize(({ cols, rows }) => transport.resize(cols, rows)),
      ]
      cleanups.push(() => {
        clearTimeout(scrollTimer)
        container.removeEventListener('paste', onPaste, true)
        container.removeEventListener('dragover', onDragOver)
        container.removeEventListener('drop', onDrop)
        for (const subscription of subscriptions) subscription.dispose()
      })
      transport.resize(term.cols, term.rows)
      setSession({ kind: 'live', status: 'connected' })
    })().catch((error: unknown) => setSession({ kind: 'error', reason: String(error) }))

    return () => {
      disposed = true
      if (attached) transport.detach()
      for (const cleanup of cleanups.reverse()) cleanup()
    }
  }, [container, transport, appearance, generation, trace])

  useEffect(() => {
    if (!screenReader || findOpen) {
      outputRef.current = null
      return
    }
    let previous: string[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    const announce = () => {
      timer = undefined
      const term = termRef.current
      if (!term) return
      const lines = visibleLines(term)
      setOutputAnnouncement(newLines(previous, lines).join('\n'))
      previous = lines
    }
    outputRef.current = () => {
      timer ??= setTimeout(announce, ANNOUNCE_DELAY_MS)
    }
    outputRef.current()
    return () => {
      clearTimeout(timer)
      outputRef.current = null
      setOutputAnnouncement('')
    }
  }, [screenReader, findOpen])

  const applyMatches = useCallback((query: string, prefer: 'first' | 'next' | 'previous') => {
    const term = termRef.current
    const nextMatches = term ? findMatches(bufferLines(term), query) : []
    setMatches(nextMatches)
    setActiveIndex((current) => {
      if (nextMatches.length === 0) {
        term?.clearSelection()
        return -1
      }
      const index =
        prefer === 'first' ? 0 : stepMatch(nextMatches.length, current, prefer === 'next' ? 1 : -1)
      const match = nextMatches[index]
      if (term && match) revealMatch(term, match)
      return index
    })
  }, [])

  const setQuery = useCallback(
    (query: string) => {
      setFindQuery(query)
      applyMatches(query, 'first')
    },
    [applyMatches],
  )

  const findNext = useCallback(() => applyMatches(findQuery, 'next'), [applyMatches, findQuery])
  const findPrevious = useCallback(
    () => applyMatches(findQuery, 'previous'),
    [applyMatches, findQuery],
  )

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindQuery('')
    setMatches([])
    setActiveIndex(-1)
    termRef.current?.clearSelection()
    termRef.current?.focus()
  }, [])

  const send = useCallback(
    (data: string) => {
      transport.input(data)
      termRef.current?.focus()
    },
    [transport],
  )
  const reconnect = useCallback(() => setGeneration((n) => n + 1), [])

  const background = appearance.theme.background ?? ''
  const findResult = findStatus(matches.length, activeIndex, findQuery)
  const announcement = screenReader && findOpen ? findResult.announcement : outputAnnouncement
  const find: TerminalFind = {
    open: findOpen,
    query: findQuery,
    status: findResult.label,
    openFind,
    closeFind,
    setQuery,
    findNext,
    findPrevious,
  }
  const linkMenu: TerminalLinkMenu | null = linkMenuRequest
    ? {
        url: linkMenuRequest.url,
        anchor: { x: linkMenuRequest.x, y: linkMenuRequest.y },
        close: closeLinkMenu,
      }
    : null
  return {
    mount,
    session,
    announcement,
    screenReader,
    background,
    find,
    linkMenu,
    dropStatus,
    send,
    reconnect,
  }
}

function observeFit(
  element: HTMLElement,
  fit: FitAddon,
  shouldFit: () => boolean = () => true,
): () => void {
  let frame = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  const run = () => {
    frame = 0
    if (!shouldFit()) return
    fit.fit()
    clearTimeout(retry)
    retry = setTimeout(() => {
      if (shouldFit()) fit.fit()
    }, FIT_RETRY_MS)
  }
  const observer = new ResizeObserver(() => {
    if (!shouldFit()) return
    frame ||= requestAnimationFrame(run)
  })
  observer.observe(element)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    clearTimeout(retry)
  }
}
