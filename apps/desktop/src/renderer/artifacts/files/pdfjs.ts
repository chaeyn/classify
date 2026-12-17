import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker'

export type PdfViewerHandle = {
  getScale(): number
  setScale(scale: number): void
  fitWidth(): void
  setPage(page: number): void
  find(query: string, again: boolean, previous: boolean): void
  printPages(onPage: (url: string, width: number, height: number) => void): Promise<void>
  destroy(): void
}

const PDF_PRINT_DPI = 150

type PdfOpenOptions = {
  container: HTMLDivElement
  viewer: HTMLDivElement
  data: Uint8Array
  BinaryDataFactory: unknown
  cMapUrl: string
  standardFontDataUrl: string
  wasmUrl: string
  onPages(count: number): void
  onPage(page: number): void
  onScale(scale: number): void
  onMatches(matches: { current: number; total: number }): void
  onLink(href: string, event: MouseEvent): void
}

type Loaded = { open(options: PdfOpenOptions): Promise<PdfViewerHandle> }

let loading: Promise<Loaded> | null = null

const quietL10n = {
  getLanguage: () => 'en',
  getDirection: () => 'ltr',
  get: (ids: string | string[]) => Promise.resolve(Array.isArray(ids) ? ids.map(() => '') : ''),
  translate: () => Promise.resolve(),
  translateOnce: () => Promise.resolve(),
  pause: () => undefined,
  resume: () => undefined,
  destroy: () => Promise.resolve(),
}

export function loadPdfjs(): Promise<Loaded> {
  loading ??= (async () => {
    const pdfjs = await import('pdfjs-dist')
    const viewerModule = await import('pdfjs-dist/web/pdf_viewer.mjs')
    pdfjs.GlobalWorkerOptions.workerPort ??= new PdfWorker()

    const open = async (options: PdfOpenOptions): Promise<PdfViewerHandle> => {
      const eventBus = new viewerModule.EventBus()
      const linkService = new viewerModule.PDFLinkService({ eventBus })
      const findController = new viewerModule.PDFFindController({ eventBus, linkService })
      const viewer = new viewerModule.PDFViewer({
        container: options.container,
        viewer: options.viewer,
        eventBus,
        linkService,
        findController,
        l10n: quietL10n as never,
        annotationMode: pdfjs.AnnotationMode.ENABLE,
        annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
        textLayerMode: 1,
      })
      linkService.setViewer(viewer)
      let fitted = true
      eventBus.on('pagesinit', () => {
        viewer.currentScaleValue = 'page-width'
        options.onPages(viewer.pagesCount)
      })
      eventBus.on('pagechanging', (event: { pageNumber: number }) =>
        options.onPage(event.pageNumber),
      )
      eventBus.on('scalechanging', (event: { scale: number }) => options.onScale(event.scale))
      const onCount = (event: { matchesCount?: { current: number; total: number } }) => {
        if (event.matchesCount) options.onMatches(event.matchesCount)
      }
      eventBus.on('updatefindmatchescount', onCount)
      eventBus.on('updatefindcontrolstate', onCount)
      const onResize = () => {
        if (fitted) viewer.currentScaleValue = 'page-width'
      }
      const observer = new ResizeObserver(onResize)
      observer.observe(options.container)
      const onClick = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null
        const link = target?.closest('.annotationLayer a')
        const href = link?.getAttribute('href') ?? ''
        if (!link || href.startsWith('#')) return
        event.preventDefault()
        event.stopPropagation()
        if (href) options.onLink(href, event)
      }
      options.viewer.addEventListener('click', onClick, true)

      const task = pdfjs.getDocument({
        data: options.data,
        BinaryDataFactory: options.BinaryDataFactory as never,
        useWorkerFetch: false,
        cMapUrl: options.cMapUrl,
        cMapPacked: true,
        standardFontDataUrl: options.standardFontDataUrl,
        wasmUrl: options.wasmUrl,
        enableXfa: false,
        isEvalSupported: false,
      } as Parameters<typeof pdfjs.getDocument>[0])
      let document: Awaited<typeof task.promise>
      try {
        document = await task.promise
      } catch (error) {
        observer.disconnect()
        options.viewer.removeEventListener('click', onClick, true)
        void task.destroy()
        throw error
      }
      viewer.setDocument(document)
      linkService.setDocument(document, null)

      return {
        getScale() {
          return viewer.currentScale
        },
        setScale(scale) {
          fitted = false
          viewer.currentScale = scale
        },
        fitWidth() {
          fitted = true
          viewer.currentScaleValue = 'page-width'
        },
        setPage(page) {
          viewer.currentPageNumber = page
        },
        find(query, again, previous) {
          eventBus.dispatch('find', {
            source: null,
            type: again ? 'again' : '',
            query,
            caseSensitive: false,
            entireWord: false,
            highlightAll: true,
            findPrevious: previous,
            matchDiacritics: false,
          })
        },
        async printPages(onPage) {
          const scale = PDF_PRINT_DPI / 72
          for (let number = 1; number <= document.numPages; number += 1) {
            const page = await document.getPage(number)
            const viewport = page.getViewport({ scale })
            const canvas = globalThis.document.createElement('canvas')
            canvas.width = Math.ceil(viewport.width)
            canvas.height = Math.ceil(viewport.height)
            await page.render({
              canvas,
              viewport,
              intent: 'print',
              annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE,
            }).promise
            const blob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, 'image/png'),
            )
            canvas.width = 0
            canvas.height = 0
            page.cleanup()
            if (!blob) throw new Error('A page could not be drawn.')
            const base = page.getViewport({ scale: 1 })
            onPage(URL.createObjectURL(blob), base.width, base.height)
          }
        },
        destroy() {
          observer.disconnect()
          options.viewer.removeEventListener('click', onClick, true)
          viewer.setDocument(null as never)
          linkService.setDocument(null, null)
          void task.destroy()
        },
      }
    }
    return { open }
  })()
  loading.catch(() => {
    loading = null
  })
  return loading
}
