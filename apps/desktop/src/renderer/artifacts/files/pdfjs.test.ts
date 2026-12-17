/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  observers: [] as {
    callback: ResizeObserverCallback
    target: Element | null
    disconnected: boolean
  }[],
}))

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?worker', () => ({
  default: class {
    postMessage() {}
  },
}))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  AnnotationMode: { ENABLE: 1, ENABLE_STORAGE: 2 },
  AnnotationEditorType: { DISABLE: 0 },
  getDocument: () => ({
    promise: Promise.resolve({ numPages: 2 }),
    destroy: vi.fn(),
  }),
}))
vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => {
  class EventBus {
    private readonly listeners = new Map<string, Set<(data: unknown) => void>>()
    on(name: string, listener: (data: unknown) => void) {
      const set = this.listeners.get(name) ?? new Set()
      set.add(listener)
      this.listeners.set(name, set)
    }
    dispatch(name: string, data: unknown) {
      for (const listener of this.listeners.get(name) ?? []) listener(data)
    }
  }
  class PDFLinkService {
    setViewer() {}
    setDocument() {}
  }
  class PDFFindController {
    destroy() {}
  }
  class PDFViewer {
    pagesCount = 2
    private scale = 0
    private value = ''
    private readonly container: HTMLElement
    private readonly eventBus: EventBus
    constructor(options: { container: HTMLElement; eventBus: EventBus }) {
      this.container = options.container
      this.eventBus = options.eventBus
    }
    get currentScale() {
      return this.scale === 0 ? 1 : this.scale
    }
    set currentScale(next: number) {
      this.apply(next)
    }
    get currentScaleValue() {
      return this.value
    }
    set currentScaleValue(next: string) {
      this.apply(next)
    }
    private apply(next: number | string) {
      const scale =
        next === 'page-width'
          ? (Number(this.container.dataset['width'] ?? 0) - 40) / 1000
          : Number(next)
      this.value = String(next)
      if (scale === this.scale) return
      this.scale = scale
      this.eventBus.dispatch('scalechanging', { scale })
    }
    setDocument() {
      this.eventBus.dispatch('pagesinit', {})
    }
  }
  return { EventBus, PDFLinkService, PDFFindController, PDFViewer }
})
vi.stubGlobal(
  'ResizeObserver',
  class {
    private readonly entry: (typeof fake.observers)[number]
    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback, target: null, disconnected: false }
      fake.observers.push(this.entry)
    }
    observe(target: Element) {
      this.entry.target = target
    }
    disconnect() {
      this.entry.disconnected = true
    }
  },
)

const { loadPdfjs } = await import('./pdfjs')

function resize(width: number) {
  const observer = fake.observers.at(-1)
  if (!observer) throw new Error('missing resize observer')
  const container = observer.target as HTMLElement
  container.dataset['width'] = String(width)
  observer.callback([], {} as ResizeObserver)
}

async function open() {
  const pdfjs = await loadPdfjs()
  const container = document.createElement('div')
  container.dataset['width'] = '540'
  const viewer = document.createElement('div')
  const scales: number[] = []
  const pages: number[] = []
  const handle = await pdfjs.open({
    container,
    viewer,
    data: new Uint8Array([1]),
    BinaryDataFactory: Object,
    cMapUrl: '',
    standardFontDataUrl: '',
    wasmUrl: '',
    onPages: (count) => pages.push(count),
    onPage: () => undefined,
    onScale: (scale) => scales.push(scale),
    onMatches: () => undefined,
    onLink: () => undefined,
  })
  return { handle, scales, pages, container }
}

afterEach(() => {
  fake.observers.length = 0
})

describe('PDF viewer scale and resize', () => {
  it('fits the page width on open, follows resizes while fitted, and stops after a zoom', async () => {
    const { handle, scales, pages, container } = await open()
    expect(pages).toEqual([2])
    expect(handle.getScale()).toBeCloseTo(0.5, 6)
    expect(scales.at(-1)).toBeCloseTo(0.5, 6)

    resize(640)
    expect(handle.getScale()).toBeCloseTo(0.6, 6)
    expect(scales.at(-1)).toBeCloseTo(0.6, 6)

    handle.setScale(0.9)
    expect(handle.getScale()).toBeCloseTo(0.9, 6)
    expect(scales.at(-1)).toBeCloseTo(0.9, 6)

    resize(740)
    expect(handle.getScale()).toBeCloseTo(0.9, 6)
    expect(scales.at(-1)).toBeCloseTo(0.9, 6)

    handle.fitWidth()
    expect(handle.getScale()).toBeCloseTo(0.7, 6)
    resize(840)
    expect(handle.getScale()).toBeCloseTo(0.8, 6)

    expect(container.dataset['width']).toBe('840')
    handle.destroy()
    expect(fake.observers.at(-1)?.disconnected).toBe(true)
  })

  it('keeps a pinch zoom when the container resizes between its events', async () => {
    const { handle, scales } = await open()

    handle.setScale(0.55)
    resize(700)
    expect(handle.getScale()).toBeCloseTo(0.55, 6)

    handle.setScale(0.6)
    resize(800)
    expect(handle.getScale()).toBeCloseTo(0.6, 6)
    expect(scales.at(-1)).toBeCloseTo(0.6, 6)
  })
})
