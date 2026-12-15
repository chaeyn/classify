// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Terminal } from 'ghostty-web'
import { installTerminalFrames } from './terminalFrames'

class Emitter<T> {
  private listeners = new Set<(value: T) => void>()
  readonly event = (listener: (value: T) => void) => {
    this.listeners.add(listener)
    return {
      dispose: () => {
        this.listeners.delete(listener)
      },
    }
  }
  fire(value: T) {
    for (const listener of [...this.listeners]) listener(value)
  }
}

class FakeRenderer {
  cursorVisible = true
  renders: number[] = []
  private blinkTimer?: ReturnType<typeof setInterval>
  constructor(cursorBlink: boolean) {
    if (cursorBlink) this.startCursorBlink()
  }
  startCursorBlink() {
    this.blinkTimer = setInterval(() => {
      this.cursorVisible = !this.cursorVisible
    }, 530)
  }
  stopCursorBlink() {
    if (this.blinkTimer !== undefined) clearInterval(this.blinkTimer)
    this.blinkTimer = undefined
    this.cursorVisible = true
  }
  render(
    _buffer: unknown,
    _forceAll: boolean,
    viewportY: number,
    _provider: unknown,
    _opacity: number,
  ) {
    this.renders.push(viewportY)
  }
  setHoveredHyperlinkId(_id: number) {}
  setHoveredLinkRange(_range: unknown) {}
}

class FakeSelection {
  readonly requests: number[] = []
  requestRender() {
    this.requests.push(1)
  }
}

class FakeTerminal {
  isOpen = false
  isDisposed = false
  element?: HTMLElement
  options: Record<string, unknown> = { theme: {}, fontSize: 13 }
  renderer?: FakeRenderer
  wasmTerm?: { getCursor(): { x: number; y: number } } | null
  selectionManager?: FakeSelection
  viewportY = 0
  targetViewportY = 0
  scrollbarOpacity = 1
  lastCursorY = 0
  animationFrameId?: number
  readonly cursor = { x: 0, y: 0 }
  readonly cursorMoveEmitter = new Emitter<void>()
  readonly scrollEmitter = new Emitter<number>()
  readonly resizeEmitter = new Emitter<{ cols: number; rows: number }>()
  readonly selectionEmitter = new Emitter<void>()
  readonly onScroll = this.scrollEmitter.event
  readonly onResize = this.resizeEmitter.event
  readonly onSelectionChange = this.selectionEmitter.event

  constructor(private readonly cursorBlink = false) {}

  startRenderLoop() {
    throw new Error('the scheduler must replace the render loop')
  }

  open(element: HTMLElement) {
    this.element = element
    this.isOpen = true
    this.wasmTerm = { getCursor: () => this.cursor }
    this.selectionManager = new FakeSelection()
    this.renderer = new FakeRenderer(this.cursorBlink)
    this.renderer.render(this.wasmTerm, true, this.viewportY, this, this.scrollbarOpacity)
    this.startRenderLoop()
  }

  write(_data: string | Uint8Array, callback?: () => void) {
    callback?.()
  }

  clear() {}
  reset() {}

  resize(cols: number, rows: number) {
    this.resizeEmitter.fire({ cols, rows })
  }

  smoothScrollTo(target: number) {
    this.targetViewportY = target
    const step = () => {
      const remaining = this.targetViewportY - this.viewportY
      if (Math.abs(remaining) < 0.01) {
        this.viewportY = this.targetViewportY
        this.scrollEmitter.fire(Math.floor(this.viewportY))
        return
      }
      this.viewportY += remaining * 0.5
      this.scrollEmitter.fire(Math.floor(this.viewportY))
      requestAnimationFrame(step)
    }
    step()
  }
}

let nextFrame: number
let frames: Map<number, FrameRequestCallback>
let requestFrame: ReturnType<typeof vi.fn>
let cancelFrame: ReturnType<typeof vi.fn>
let disposers: (() => void)[]

function flushFrame(time = 0) {
  const queued = [...frames.values()]
  frames.clear()
  for (const callback of queued) callback(time)
}

function setup(options: { active?: () => boolean; cursorBlink?: boolean } = {}) {
  const term = new FakeTerminal(options.cursorBlink ?? false)
  const framesApi = installTerminalFrames(term as unknown as Terminal, {
    active: options.active,
  })
  disposers.push(framesApi.dispose)
  const host = document.createElement('div')
  document.body.appendChild(host)
  term.open(host)
  term.renderer?.renders.splice(0)
  return { term, framesApi, host }
}

beforeEach(() => {
  nextFrame = 1
  frames = new Map()
  disposers = []
  requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = nextFrame
    nextFrame += 1
    frames.set(id, callback)
    return id
  })
  cancelFrame = vi.fn((id: number) => {
    frames.delete(id)
  })
  vi.stubGlobal('requestAnimationFrame', requestFrame)
  vi.stubGlobal('cancelAnimationFrame', cancelFrame)
})

afterEach(() => {
  for (const dispose of disposers.reverse()) dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('installTerminalFrames', () => {
  it('draws once after output and updates the cursor position', () => {
    const { term } = setup()
    const cursorMove = vi.spyOn(term.cursorMoveEmitter, 'fire')
    term.cursor.y = 3
    term.write('hello')
    expect(requestFrame).toHaveBeenCalledTimes(1)
    flushFrame()
    expect(term.renderer?.renders).toEqual([0])
    expect(cursorMove).toHaveBeenCalledTimes(1)
    expect(term.lastCursorY).toBe(3)
    expect(requestFrame).toHaveBeenCalledTimes(1)
  })

  it('draws on pointer, key and wheel input', () => {
    const { term, host } = setup()
    for (const type of ['pointermove', 'keydown', 'wheel']) {
      const before = term.renderer?.renders.length ?? 0
      host.dispatchEvent(new Event(type, { bubbles: true }))
      flushFrame()
      expect(term.renderer?.renders.length).toBe(before + 1)
    }
  })

  it('draws on resize, theme change and selection', () => {
    const { term } = setup()
    term.resize(100, 30)
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(1)
    term.options['theme'] = { background: '#000000' }
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(2)
    term.selectionManager?.requestRender()
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(3)
    expect(term.selectionManager?.requests).toHaveLength(1)
  })

  it('keeps drawing during a smooth scroll and stops when it ends', () => {
    const { term } = setup()
    term.smoothScrollTo(10)
    for (let count = 0; count < 20 && frames.size > 0; count += 1) flushFrame()
    const renders = term.renderer?.renders ?? []
    expect(renders.length).toBeGreaterThan(2)
    expect(renders.at(-1)).toBe(10)
    const after = renders.length
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(after)
  })

  it('requests no frames while idle without blinking', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    vi.stubGlobal('cancelAnimationFrame', cancelFrame)
    const { term } = setup()
    vi.advanceTimersByTime(5_000)
    flushFrame()
    expect(requestFrame).not.toHaveBeenCalled()
    expect(term.renderer?.renders).toEqual([])
  })

  it('draws only for the cursor blink while idle', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    vi.stubGlobal('cancelAnimationFrame', cancelFrame)
    const { term } = setup({ cursorBlink: true })
    expect(term.renderer?.cursorVisible).toBe(true)
    for (let tick = 0; tick < 5; tick += 1) {
      vi.advanceTimersByTime(530)
      expect(requestFrame).toHaveBeenCalledTimes(tick + 1)
      flushFrame()
    }
    expect(term.renderer?.renders).toHaveLength(5)
    expect(term.renderer?.cursorVisible).toBe(false)
  })

  it('requests no frames while suspended or hidden and catches up when shown', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    vi.stubGlobal('cancelAnimationFrame', cancelFrame)
    let active = false
    const { term, framesApi } = setup({ active: () => active, cursorBlink: true })
    term.write('data')
    term.scrollEmitter.fire(1)
    term.element?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(5_000)
    flushFrame()
    expect(requestFrame).not.toHaveBeenCalled()
    expect(term.renderer?.renders).toEqual([])

    active = true
    framesApi.sync()
    expect(requestFrame).toHaveBeenCalledTimes(1)
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(1)

    term.write('more')
    active = false
    framesApi.sync()
    expect(cancelFrame).toHaveBeenCalledTimes(1)
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(1)
  })

  it('requests no frames while the document is hidden', () => {
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden' as DocumentVisibilityState)
    const { term } = setup()
    term.write('hidden')
    expect(requestFrame).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(requestFrame).toHaveBeenCalledTimes(1)
    flushFrame()
    expect(term.renderer?.renders).toHaveLength(1)
  })
})
