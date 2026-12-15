import type { Terminal } from 'ghostty-web'

type FrameRenderer = {
  cursorVisible: boolean
  render(
    buffer: unknown,
    forceAll: boolean,
    viewportY: number,
    provider: unknown,
    scrollbarOpacity: number,
  ): void
  setHoveredHyperlinkId(id: number): void
  setHoveredLinkRange(range: unknown): void
}

type FrameSelection = {
  requestRender(): void
}

type FrameWasm = {
  getCursor(): { x: number; y: number }
}

type FrameEvent = { dispose(): void }

type FrameTerminal = {
  isOpen: boolean
  isDisposed: boolean
  element?: HTMLElement
  options: object
  renderer?: FrameRenderer
  wasmTerm?: FrameWasm | null
  selectionManager?: FrameSelection
  viewportY: number
  scrollbarOpacity: number
  lastCursorY: number
  animationFrameId?: number
  cursorMoveEmitter: { fire(): void }
  startRenderLoop(): void
  write(data: string | Uint8Array, callback?: () => void): void
  clear(): void
  reset(): void
  onScroll(listener: (viewportY: number) => void): FrameEvent
  onResize(listener: (event: { cols: number; rows: number }) => void): FrameEvent
  onSelectionChange(listener: () => void): FrameEvent
}

const POINTER_EVENTS = [
  'keydown',
  'paste',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'pointerleave',
  'pointerenter',
  'mousedown',
  'mousemove',
  'mouseup',
  'mouseleave',
  'mouseenter',
  'click',
  'dblclick',
  'contextmenu',
  'wheel',
  'touchstart',
  'touchmove',
  'touchend',
  'focus',
  'blur',
]

export type TerminalFrames = {
  readonly start: () => void
  readonly request: () => void
  readonly sync: () => void
  readonly dispose: () => void
}

export function installTerminalFrames(
  term: Terminal,
  options: { active?: () => boolean } = {},
): TerminalFrames {
  const target = term as unknown as FrameTerminal
  const active = options.active ?? (() => true)
  let attached = false
  let disposed = false
  let pending = false
  const cleanups: (() => void)[] = []

  const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  const allowed = () =>
    !disposed && attached && target.isOpen && !target.isDisposed && active() && visible()

  const cancel = () => {
    if (!pending) return
    pending = false
    const id = target.animationFrameId
    if (id !== undefined) {
      cancelAnimationFrame(id)
      target.animationFrameId = undefined
    }
  }

  const draw = () => {
    pending = false
    target.animationFrameId = undefined
    if (!allowed()) return
    const renderer = target.renderer
    const wasm = target.wasmTerm
    if (!renderer || !wasm) return
    renderer.render(wasm, false, target.viewportY, term, target.scrollbarOpacity)
    const cursor = wasm.getCursor()
    if (cursor.y !== target.lastCursorY) {
      target.lastCursorY = cursor.y
      target.cursorMoveEmitter.fire()
    }
  }

  const request = () => {
    if (!allowed() || pending) return
    pending = true
    target.animationFrameId = requestAnimationFrame(draw)
  }

  const wrapHover = (renderer: FrameRenderer) => {
    const hoveredId = renderer.setHoveredHyperlinkId
    renderer.setHoveredHyperlinkId = (id: number) => {
      hoveredId.call(renderer, id)
      request()
    }
    cleanups.push(() => {
      renderer.setHoveredHyperlinkId = hoveredId
    })
    const linkRange = renderer.setHoveredLinkRange
    renderer.setHoveredLinkRange = (range: unknown) => {
      linkRange.call(renderer, range)
      request()
    }
    cleanups.push(() => {
      renderer.setHoveredLinkRange = linkRange
    })
  }

  const start = () => {
    if (attached || disposed) return
    attached = true
    const renderer = target.renderer
    if (!renderer) return
    let cursorVisible = renderer.cursorVisible
    Object.defineProperty(renderer, 'cursorVisible', {
      configurable: true,
      enumerable: true,
      get: () => cursorVisible,
      set: (value: boolean) => {
        cursorVisible = value
        request()
      },
    })
    cleanups.push(() => {
      Object.defineProperty(renderer, 'cursorVisible', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: cursorVisible,
      })
    })
    wrapHover(renderer)
    const selection = target.selectionManager
    if (selection) {
      const original = selection.requestRender
      selection.requestRender = function (this: FrameSelection) {
        original.call(this)
        request()
      }
      cleanups.push(() => {
        selection.requestRender = original
      })
    }
    const originalWrite = target.write
    target.write = function (this: FrameTerminal, data, callback) {
      originalWrite.call(this, data, callback)
      request()
    }
    cleanups.push(() => {
      target.write = originalWrite
    })
    const originalClear = target.clear
    target.clear = function (this: FrameTerminal) {
      originalClear.call(this)
      request()
    }
    cleanups.push(() => {
      target.clear = originalClear
    })
    const originalReset = target.reset
    target.reset = function (this: FrameTerminal) {
      originalReset.call(this)
      request()
    }
    cleanups.push(() => {
      target.reset = originalReset
    })
    const originalOptions = target.options
    target.options = new Proxy(originalOptions, {
      set(object, property, value) {
        const result = Reflect.set(object, property, value)
        request()
        return result
      },
    })
    cleanups.push(() => {
      target.options = originalOptions
    })
    for (const event of [
      target.onScroll(() => request()),
      target.onResize(() => request()),
      target.onSelectionChange(() => request()),
    ]) {
      cleanups.push(() => event.dispose())
    }
    const element = target.element
    if (element) {
      const onInput = () => request()
      for (const type of POINTER_EVENTS) {
        element.addEventListener(type, onInput, { capture: true, passive: true })
      }
      cleanups.push(() => {
        for (const type of POINTER_EVENTS) {
          element.removeEventListener(type, onInput, { capture: true })
        }
      })
    }
    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (visible()) request()
        else cancel()
      }
      document.addEventListener('visibilitychange', onVisibility)
      cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility))
    }
  }

  const sync = () => {
    if (allowed()) request()
    else cancel()
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    cancel()
    for (const cleanup of cleanups.reverse()) cleanup()
    cleanups.length = 0
  }

  target.startRenderLoop = start
  return { start, request, sync, dispose }
}
