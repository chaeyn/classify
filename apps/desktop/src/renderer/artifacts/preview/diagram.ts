import type { SyntaxNodeRef } from '@lezer/common'
import type { EditorState } from '@codemirror/state'
import { Decoration, WidgetType } from '@codemirror/view'
import type { Mermaid } from 'mermaid'
import { rangeIsSource } from './source'
import type { RichRange } from './frontMatter'
import { t } from '../../i18n'

let mermaidPromise: Promise<Mermaid> | null = null
let diagramSerial = 0

function diagramTheme(): 'dark' | 'default' {
  return document.querySelector('[data-theme]')?.getAttribute('data-theme') === 'dark'
    ? 'dark'
    : 'default'
}

function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import('mermaid').then((mod) => mod.default)
  return mermaidPromise.then((mermaid) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: diagramTheme(),
      fontFamily: 'inherit',
    })
    return mermaid
  })
}

function safeSvg(svg: string): boolean {
  return svg.includes('<svg') && !/<(?:script|iframe|foreignObject)\b/i.test(svg)
}

function svgOpenTag(svg: string): string {
  return /<svg\b[^>]*>/.exec(svg)?.[0] ?? ''
}

function svgLength(open: string, name: string): number {
  const match = new RegExp(`\\b${name}="([\\d.]+)`).exec(open)
  const value = match ? Number(match[1]) : Number.NaN
  return Number.isFinite(value) && value > 0 ? value : Number.NaN
}

export function diagramFrameSize(svg: string): { width: number | null; height: number } {
  const open = svgOpenTag(svg)
  const box = /\bviewBox="[-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+)"/.exec(open)
  const width = svgLength(open, 'width')
  const height = svgLength(open, 'height')
  const boxWidth = box ? Number(box[1]) : Number.NaN
  const boxHeight = box ? Number(box[2]) : Number.NaN
  const rawWidth = Number.isFinite(width) ? width : boxWidth
  const rawHeight = Number.isFinite(height) ? height : boxHeight
  return {
    width: Number.isFinite(rawWidth) && rawWidth > 0 ? Math.round(Math.min(rawWidth, 960)) : null,
    height:
      Number.isFinite(rawHeight) && rawHeight > 0
        ? Math.round(Math.min(Math.max(rawHeight, 32), 280))
        : 96,
  }
}

function sandboxedFrame(svg: string): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  frame.className = 'cm-md-diagram-frame'
  frame.setAttribute('sandbox', '')
  frame.title = t('artifacts.diagram.title')
  frame.setAttribute('tabindex', '-1')
  const size = diagramFrameSize(svg)
  frame.style.height = `${size.height}px`
  if (size.width) frame.style.width = `${size.width}px`
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:transparent}svg{max-width:100%;height:auto}</style></head><body>${svg}</body></html>`
  return frame
}

class DiagramWidget extends WidgetType {
  constructor(readonly source: string) {
    super()
  }

  override eq(other: DiagramWidget): boolean {
    return other.source === this.source
  }

  toDOM(): HTMLElement {
    const host = document.createElement('div')
    host.className = 'cm-md-diagram'
    const pending = document.createElement('p')
    pending.className = 'cm-md-diagram-pending'
    pending.textContent = t('artifacts.diagram.drawing')
    host.append(pending)
    const id = `mdDiagram${(diagramSerial += 1)}`
    void loadMermaid()
      .then(async (mermaid) => {
        if (!host.isConnected) return
        const holder = document.createElement('div')
        holder.style.position = 'fixed'
        holder.style.left = '-10000px'
        holder.style.top = '0'
        holder.style.width = '800px'
        document.body.append(holder)
        try {
          const drawn = await mermaid.render(id, this.source, holder)
          if (!host.isConnected) return
          if (!safeSvg(drawn.svg)) {
            host.replaceChildren(diagramError())
            return
          }
          host.replaceChildren(sandboxedFrame(drawn.svg))
        } catch {
          if (host.isConnected) host.replaceChildren(diagramError())
        } finally {
          holder.remove()
          document.getElementById(id)?.remove()
        }
      })
      .catch(() => {
        if (host.isConnected) host.replaceChildren(diagramError())
      })
    return host
  }
}

function diagramError(): HTMLElement {
  const note = document.createElement('p')
  note.className = 'cm-md-diagram-error'
  note.setAttribute('role', 'alert')
  note.textContent = t('artifacts.diagram.error')
  return note
}

function codeSource(state: EditorState, node: SyntaxNodeRef): string | null {
  const info = node.node.getChild('CodeInfo')
  if (!info) return null
  const lang = state.doc.sliceString(info.from, info.to).trim().split(/\s+/)[0]?.toLowerCase()
  if (lang !== 'mermaid') return null
  const parts = node.node.getChildren('CodeText')
  if (parts.length === 0) return ''
  return parts.map((part) => state.doc.sliceString(part.from, part.to)).join('\n')
}

export function pushDiagram(state: EditorState, node: SyntaxNodeRef, ranges: RichRange[]): void {
  const source = codeSource(state, node)
  if (source === null || source.trim() === '') return
  if (rangeIsSource(state, node.from, node.to)) return
  ranges.push({
    from: node.from,
    to: node.to,
    deco: Decoration.replace({
      widget: new DiagramWidget(source.trim()),
      block: true,
    }),
  })
}
