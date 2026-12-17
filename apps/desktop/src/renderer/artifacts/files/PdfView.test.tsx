/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UiProvider } from '../../assistant/ui'
import { PdfView } from './PdfView'

const pdf = vi.hoisted(() => ({
  scale: 0.5,
  initialScale: 0.5,
  setScaleCalls: [] as number[],
  fitWidthCalls: 0,
}))

vi.mock('./pdfAssets', () => ({
  BundledPdfData: Object,
  PDF_DATA_BASES: { cMapUrl: '', standardFontDataUrl: '', wasmUrl: '' },
}))
vi.mock('./pdfLinks', () => ({ openPdfLink: vi.fn() }))
vi.mock('./pdfPrint', () => ({ printPdf: vi.fn() }))
vi.mock('./pdfjs', () => ({
  loadPdfjs: async () => ({
    open: async (options: { onPages(count: number): void; onScale(scale: number): void }) => {
      pdf.scale = pdf.initialScale
      options.onPages(2)
      options.onScale(pdf.scale)
      return {
        getScale: () => pdf.scale,
        setScale(next: number) {
          pdf.setScaleCalls.push(next)
          if (next === pdf.scale) return
          pdf.scale = next
          options.onScale(next)
        },
        fitWidth() {
          pdf.fitWidthCalls += 1
          if (pdf.scale === pdf.initialScale) return
          pdf.scale = pdf.initialScale
          options.onScale(pdf.scale)
        },
        setPage: vi.fn(),
        find: vi.fn(),
        printPages: vi.fn(),
        destroy: vi.fn(),
      }
    },
  }),
}))

function show({ focused = true }: { focused?: boolean } = {}) {
  const outside = document.createElement('button')
  outside.textContent = 'outside'
  document.body.appendChild(outside)
  const view = render(
    <UiProvider container={null}>
      <section className="workspace-pane" data-focused={focused || undefined} tabIndex={-1}>
        <PdfView bytes={new Uint8Array([1])} onError={vi.fn()} />
      </section>
    </UiProvider>,
  )
  return { ...view, outside }
}

function scaleButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('.file-pdf-scale')
  if (!button) throw new Error('missing scale button')
  return button
}

function zoomButton(name: RegExp): HTMLButtonElement {
  const button = screen
    .getAllByRole('button', { name })
    .find((element) => element.classList.contains('file-bar-button'))
  if (!button) throw new Error(`missing ${String(name)} button`)
  return button as HTMLButtonElement
}

function scroll(): HTMLDivElement {
  const element = document.querySelector<HTMLDivElement>('.file-pdf-scroll')
  if (!element) throw new Error('missing scroll container')
  return element
}

async function ready() {
  await waitFor(() => expect(scaleButton().textContent).toBe('50%'))
}

beforeEach(() => {
  pdf.initialScale = 0.5
  pdf.scale = 0.5
  pdf.setScaleCalls.length = 0
  pdf.fitWidthCalls = 0
})

afterEach(() => {
  cleanup()
  document.querySelectorAll('body > button').forEach((element) => element.remove())
  vi.restoreAllMocks()
})

describe('PdfView zoom', () => {
  it('zooms two steps for Cmd+= pressed twice in one burst', async () => {
    const { container } = show()
    await ready()
    expect(container.querySelector('.file-pdf')?.textContent).toContain('50%')

    act(() => {
      for (let step = 0; step < 2; step += 1) {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: '=',
            code: 'Equal',
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
    })

    expect(pdf.scale).toBeCloseTo(0.5 * 1.2 ** 2, 6)
    expect(scaleButton().textContent).toBe('72%')
  })

  it('does not leave the zoom shortcut to the workspace when the PDF pane is focused', async () => {
    show()
    await ready()
    const bubble = vi.fn()
    window.addEventListener('keydown', bubble)

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '=',
          code: 'Equal',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })

    expect(pdf.scale).toBeCloseTo(0.6, 6)
    expect(bubble).not.toHaveBeenCalled()
  })

  it('ignores the shortcut when focus is in another pane', async () => {
    const { outside } = show({ focused: false })
    await ready()
    outside.focus()

    act(() => {
      outside.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '=',
          code: 'Equal',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })

    expect(pdf.scale).toBe(0.5)
    expect(pdf.setScaleCalls).toEqual([])
  })

  it('accumulates every trackpad pinch event into the target scale', async () => {
    show()
    await ready()

    act(() => {
      for (let tick = 0; tick < 10; tick += 1) {
        scroll().dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: -4,
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
    })

    const expected = 0.5 * Math.exp(40 / 300)
    expect(pdf.scale).toBeCloseTo(expected, 6)
    expect(scaleButton().textContent).toBe(`${String(Math.round(expected * 100))}%`)
  })

  it('does not revert a button zoom when a pinch follows in the same burst', async () => {
    show()
    await ready()
    const zoomIn = zoomButton(/zoom in/i)

    act(() => {
      zoomIn.click()
      scroll().dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -4,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })

    expect(pdf.scale).toBeCloseTo(0.5 * 1.2 * Math.exp(4 / 300), 6)
  })

  it('clamps at 25% and 500%', async () => {
    show()
    await ready()
    const zoomOut = zoomButton(/zoom out/i)
    const zoomIn = zoomButton(/zoom in/i)

    act(() => {
      for (let step = 0; step < 20; step += 1) zoomOut.click()
    })
    expect(pdf.scale).toBe(0.25)
    expect(scaleButton().textContent).toBe('25%')
    await waitFor(() => expect(zoomOut.disabled).toBe(true))

    act(() => {
      for (let step = 0; step < 40; step += 1) zoomIn.click()
    })
    expect(pdf.scale).toBe(5)
    expect(scaleButton().textContent).toBe('500%')
    await waitFor(() => expect(zoomIn.disabled).toBe(true))
    expect(zoomOut.disabled).toBe(false)
  })

  it('fits the page width again from Cmd+0 and the percent button', async () => {
    show()
    await ready()
    const zoomIn = zoomButton(/zoom in/i)

    act(() => {
      zoomIn.click()
      zoomIn.click()
    })
    await waitFor(() => expect(scaleButton().textContent).toBe('72%'))

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '0',
          code: 'Digit0',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await waitFor(() => expect(scaleButton().textContent).toBe('50%'))
    expect(pdf.fitWidthCalls).toBe(1)

    act(() => {
      zoomIn.click()
    })
    await waitFor(() => expect(scaleButton().textContent).toBe('60%'))
    act(() => {
      scaleButton().click()
    })
    await waitFor(() => expect(scaleButton().textContent).toBe('50%'))
    expect(pdf.fitWidthCalls).toBe(2)
  })

  it('focuses the find box from Cmd+F even when focus is outside the viewer', async () => {
    show()
    await ready()
    const input = screen.getByRole('searchbox', { name: /find/i })

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'f',
          code: 'KeyF',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })

    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'budget' } })
    expect((input as HTMLInputElement).value).toBe('budget')
  })
})
